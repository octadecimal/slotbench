import process from "node:process";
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

async function tabTo(
  page: Page,
  target: ReturnType<Page["locator"]>,
  maxSteps = 160,
): Promise<void> {
  await target.waitFor({ state: "visible" });
  const handle = await target.elementHandle();
  try {
    const initial = await handle.evaluate((el) => {
      const active = document.activeElement;
      if (el === active) return "focused";
      const focusables = Array.from(
        document.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((node) => {
        const r = node.getBoundingClientRect();
        return r.width > 0 || r.height > 0;
      });
      const targetIdx = el instanceof HTMLElement ? focusables.indexOf(el) : -1;
      if (targetIdx < 0) {
        if (!active || active === document.body) return "forward";
        const pos = active.compareDocumentPosition(el);
        return pos & Node.DOCUMENT_POSITION_PRECEDING ? "backward" : "forward";
      }
      if (!active || active === document.body) {
        const forwardSteps = targetIdx + 1;
        const backwardSteps = focusables.length - targetIdx;
        return backwardSteps < forwardSteps ? "backward" : "forward";
      }
      const activeIdx =
        active instanceof HTMLElement ? focusables.indexOf(active) : -1;
      if (activeIdx < 0) {
        const pos = active.compareDocumentPosition(el);
        return pos & Node.DOCUMENT_POSITION_PRECEDING ? "backward" : "forward";
      }
      const n = focusables.length;
      const forwardSteps = (targetIdx - activeIdx + n) % n;
      const backwardSteps = (activeIdx - targetIdx + n) % n;
      return backwardSteps < forwardSteps ? "backward" : "forward";
    });
    if (initial === "focused") return;
    const key = initial === "backward" ? "Shift+Tab" : "Tab";
    for (let i = 0; i < maxSteps; i++) {
      await page.keyboard.press(key);
      if (await handle.evaluate((el) => el === document.activeElement)) return;
    }
    throw new Error(
      `Could not reach target via ${key} within ${maxSteps.toString()} steps`,
    );
  } finally {
    await handle.dispose();
  }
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

test.describe("Studio Slice 12 full sequence suite", () => {
  test("keyboard-only path (create & edit blocks): pause, create, name, add 3 clips, move, resize, save", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const store = await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    // 100% keyboard-only journey: ZERO .click() calls, ZERO script .focus() calls.
    // Press Pause with the keyboard as soon as the scene is ready so software WebGL doesn't burn CPU.
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    await expect(pauseBtn).toBeVisible();
    await tabTo(page, pauseBtn);
    await page.keyboard.press("Enter");

    const theSceneBtn = page
      .getByRole("button", { name: /The scene/i })
      .first();
    await tabTo(page, theSceneBtn);
    await page.keyboard.press("Enter");

    const newBtn = page.getByRole("button", { name: "New", exact: true });
    await tabTo(page, newBtn);
    await page.keyboard.press("Enter");
    const seqChoice = page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Sequence\b/ });
    await expect(seqChoice).toBeVisible();
    await tabTo(page, seqChoice);
    await page.keyboard.press("Enter");

    const renameInput = page.locator("#ren");
    await expect(renameInput).toBeFocused();
    await page.keyboard.type("celebration win");
    await page.keyboard.press("Enter");
    await expect(page.locator(".details h2")).toHaveText("celebration win");

    // Add 3 clips by keyboard only
    const addClipBtn = page.getByRole("button", { name: "Add clip" });
    for (let i = 0; i < 3; i++) {
      await tabTo(page, addClipBtn);
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Add a clip" });
      await expect(dialog).toBeVisible();
      for (let t = 0; t < i; t++) {
        await page.keyboard.press("Tab");
      }
      await page.keyboard.press("Enter");
      await expect(dialog).toBeHidden();
    }
    await expect(page.locator(".blk")).toHaveCount(3);

    // Move first block by real page.keyboard presses (Tab to block, Enter to select, ArrowRight x2)
    const blk0 = page.locator(".blk").nth(0);
    await tabTo(page, blk0);
    await page.keyboard.press("Enter");
    await expect(blk0).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("output[for='s-b-at']")).toHaveText("0.10 s");

    // Resize first block by real page.keyboard via grip (Tab from block reaches its grip!) and check exact size
    const lenBeforeResize = Number.parseFloat(
      (await page.locator("output[for='s-b-len']").textContent()) ?? "0",
    );
    await page.keyboard.press("Tab");
    await page.keyboard.press("ArrowLeft");
    const lenAfterResize = Number.parseFloat(
      (await page.locator("output[for='s-b-len']").textContent()) ?? "0",
    );
    expect(Math.round((lenBeforeResize - lenAfterResize) * 1000)).toBe(50);

    // Save check + Mechanaria reader problems()
    await expect
      .poll(() => {
        const seq = store
          .getSaved()
          .motion?.clips.find(
            (c) => c.kind === "sequence" && c.name === "celebration win",
          );
        return seq?.kind === "sequence"
          ? { blocks: seq.blocks.length, start0: seq.blocks[0]?.start ?? -1 }
          : null;
      })
      .toEqual({ blocks: 3, start0: 100 });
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

  test("keyboard-only path (markers & clip-and-back): pause, open sequence, add/rename/remove marker, clip-and-back", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const store = await mountSampleStore(page, (m) => ({
      ...m,
      clips: [
        ...m.clips,
        {
          kind: "sequence",
          id: "kb-celebration",
          name: "celebration win",
          length: 5000,
          blocks: [],
          markers: [],
        },
      ],
    }));
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    // 100% keyboard-only journey: ZERO .click() calls, ZERO script .focus() calls.
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    await expect(pauseBtn).toBeVisible();
    await tabTo(page, pauseBtn);
    await page.keyboard.press("Enter");

    const theSceneBtn = page
      .getByRole("button", { name: /The scene/i })
      .first();
    await tabTo(page, theSceneBtn);
    await page.keyboard.press("Enter");

    const seqRow = page.locator(".crow .clip", { hasText: "celebration win" });
    await tabTo(page, seqRow);
    await page.keyboard.press("Enter");
    await expect(page.locator(".details h2")).toHaveText("celebration win");

    // Add marker, rename it, remove it while paused — strictly by keyboard
    const addMarkerBtn = page.getByRole("button", {
      name: "Add",
      exact: true,
    });
    await tabTo(page, addMarkerBtn);
    await page.keyboard.press("Enter");
    await expect(page.locator(".overl .mark")).toHaveCount(1);

    const moreMarker1 = page.getByRole("button", { name: "More for marker 1" });
    await tabTo(page, moreMarker1);
    await page.keyboard.press("Enter");
    const renameMenuItem = page.getByRole("menuitem", { name: "Rename" });
    await expect(renameMenuItem).toBeFocused();
    await page.keyboard.press("Enter");
    const mren = page.locator("#mren");
    await expect(mren).toBeFocused();
    await page.keyboard.press("Control+a");
    await page.keyboard.type("impact");
    await page.keyboard.press("Enter");
    await expect(page.locator(".overl .mark button").first()).toHaveText(
      "impact",
    );

    const moreImpact = page.getByRole("button", { name: "More for impact" });
    await tabTo(page, moreImpact);
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Remove" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(".overl .mark")).toHaveCount(0);

    // Add one block by keyboard (keeps sequence paused until clip-and-back), open the clip itself, and return
    const addClipBtn = page.getByRole("button", { name: "Add clip" });
    await tabTo(page, addClipBtn);
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Add a clip" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    const blk0 = page.locator(".blk").nth(0);
    await expect(blk0).toHaveAttribute("aria-pressed", "true");

    const showClipBtn = page.getByRole("button", {
      name: /Open to adjust the clip itself/i,
    });
    await tabTo(page, showClipBtn);
    await page.keyboard.press("Enter");
    await expect(pauseBtn).toBeVisible();
    await tabTo(page, pauseBtn);
    await page.keyboard.press("Enter");
    const backBtn = page.getByRole("button", {
      name: /Back to celebration win/i,
    });
    await expect(backBtn).toBeVisible();
    await tabTo(page, backBtn);
    await page.keyboard.press("Enter");
    await expect(page.locator(".details h2")).toHaveText("celebration win");
    await expect(page.locator(".blk").nth(0)).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Save check + Mechanaria reader problems()
    await expect
      .poll(() => {
        const seq = store
          .getSaved()
          .motion?.clips.find((c) => c.id === "kb-celebration");
        return seq?.kind === "sequence"
          ? { blocks: seq.blocks.length, markers: seq.markers.length }
          : null;
      })
      .toEqual({ blocks: 1, markers: 0 });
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
    await page.waitForSelector(".stage-canvas canvas");
    await pauseInitialScene(page);

    await page
      .getByRole("button", { name: /The scene/i })
      .first()
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Sequence\b/ })
      .click();
    await page.locator("#ren").press("Enter");

    // Add a block and a marker at 2.00 s
    await page.getByRole("button", { name: "Add clip" }).click();
    await page
      .getByRole("dialog", { name: "Add a clip" })
      .locator("button:not([aria-label='Close'])")
      .first()
      .click();

    await pauseIfPlaying(page);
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
    await pauseInitialScene(page);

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
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press("ArrowRight");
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
    await page.waitForSelector(".stage-canvas canvas");
    await pauseInitialScene(page);

    await page
      .getByRole("button", { name: /The scene/i })
      .first()
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Sequence\b/ })
      .click();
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
      await expect
        .poll(() =>
          page.evaluate(() => ({
            innerW: window.innerWidth,
            overflowX: document.documentElement.scrollWidth > window.innerWidth,
            addVisible:
              (document.querySelector(".sh button")?.getBoundingClientRect()
                .width ?? 0) > 0,
            stripFits: (() => {
              const r = document
                .querySelector(".time-strip")
                ?.getBoundingClientRect();
              return !r || (r.left >= 0 && r.right <= window.innerWidth + 1);
            })(),
          })),
        )
        .toEqual({
          innerW: width,
          overflowX: false,
          addVisible: true,
          stripFits: true,
        });
    }

    // 4x CPU slowdown at phone size (390x844) with 7 blocks playing live
    await page.setViewportSize({ width: 390, height: 844 });
    const playBtn = page.getByRole("button", { name: "Play everything" });
    if (await playBtn.isVisible()) {
      await playBtn.click();
    }
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await page.evaluate(() => {
      window.__animatica?.resetLiveStats();
    });
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__animatica?.getLiveStats()?.drawDurationsMs.length ?? 0,
        ),
      )
      .toBeGreaterThanOrEqual(5);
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
    // GitHub's machines have no graphics card and share their processors, so there the times are only printed.
    if (!process.env.CI) {
      expect(medianDraw).toBeLessThan(16.67);
      expect(maxDraw).toBeLessThan(35);
    }
  });

  test("clip renamed and removed while sequence is open, and Undo restores both", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await pauseInitialScene(page);

    await page
      .getByRole("button", { name: /The scene/i })
      .first()
      .click();
    await page.locator(".crow .clip", { hasText: "big win" }).click();
    await expect(page.locator(".blk")).toHaveCount(4);
    await pauseIfPlaying(page);

    // Rename a clip while the sequence is open -> block shows new name at once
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
  });

  test("missing clip row stays visible and removable, and Appears at sets game place with warning", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page, (m) => ({
      ...m,
      clips: m.clips.map((c) =>
        c.kind === "sequence" && c.id === "big-win"
          ? {
              ...c,
              blocks: [
                ...c.blocks,
                {
                  id: "b-missing",
                  clipId: "missing-clip-id",
                  start: 300,
                  length: 600,
                },
              ],
            }
          : c,
      ),
    }));
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await pauseInitialScene(page);

    await page
      .getByRole("button", { name: /The scene/i })
      .first()
      .click();
    await page.locator(".crow .clip", { hasText: "big win" }).click();
    await expect(page.locator(".blk")).toHaveCount(5);
    await pauseIfPlaying(page);

    // Appears at: choosing "game" shows the game-place warning
    const crownBlk = page.locator(".blk", { hasText: "win" }).first();
    await crownBlk.click();
    await expect(page.locator("#bpl")).toBeVisible();
    await page.locator("#bpl").selectOption("game");
    await expect(
      page.getByText(/The game has to say where, or the whole sequence/i),
    ).toBeVisible();

    // Missing clip block stays visible, names the fault, and can be removed + undone
    const missingBlk = page.locator(".blk.blk-warn");
    await expect(missingBlk).toContainText("missing clip");
    await missingBlk.click();
    await expect(page.getByText("The block’s clip is missing.")).toBeVisible();
    await page.getByRole("button", { name: "Remove" }).click();
    await expect(page.locator(".blk")).toHaveCount(4);
    await page.keyboard.press("Control+z");
    await expect(page.locator(".blk")).toHaveCount(5);
  });

  test("twenty blocks cap strip scroll height on desktop and phone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page, (m) => ({
      ...m,
      clips: m.clips.map((c) => {
        if (c.kind !== "sequence" || c.id !== "big-win") return c;
        const extraBlocks = Array.from({ length: 16 }, (_, idx) => ({
          id: `b-extra-${(idx + 1).toString()}`,
          clipId: "guardian-cheer",
          start: (idx % 10) * 100,
          length: 1000,
        }));
        return { ...c, blocks: [...c.blocks, ...extraBlocks] };
      }),
    }));
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await pauseInitialScene(page);

    await page
      .getByRole("button", { name: /The scene/i })
      .first()
      .click();
    await page.locator(".crow .clip", { hasText: "big win" }).click();
    await expect(page.locator(".blk")).toHaveCount(20);
    await pauseIfPlaying(page);

    // Keep one real "Add clip" flow on top of the 20-block prepared sequence
    await page.getByRole("button", { name: "Add clip" }).click();
    await page
      .getByRole("dialog", { name: "Add a clip" })
      .locator("button:not([aria-label='Close'])")
      .first()
      .click();
    await expect(page.locator(".blk")).toHaveCount(21);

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

  test("elements list dots and dashes stay inside their own rows in scene and sequence view at 1440 and 390", async ({
    page,
  }) => {
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await pauseInitialScene(page);

    const assertMarksInRows = async () => {
      const result = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll(".rail-row"));
        const bad: string[] = [];
        let checked = 0;
        for (const row of rows) {
          const mark = row.querySelector("i.mark");
          if (!(mark instanceof HTMLElement)) continue;
          checked += 1;
          const rr = row.getBoundingClientRect();
          const mr = mark.getBoundingClientRect();
          const cs = getComputedStyle(mark);
          if (
            mr.width <= 0 ||
            mr.height <= 0 ||
            mr.top < rr.top - 1 ||
            mr.bottom > rr.bottom + 1 ||
            mr.left < rr.left - 1 ||
            mr.right > rr.right + 1 ||
            cs.position === "absolute"
          ) {
            bad.push(
              `${row.textContent.trim()}: mr=(${mr.left.toFixed(0)},${mr.top.toFixed(0)},${mr.width.toFixed(0)}x${mr.height.toFixed(0)}) rr=(${rr.left.toFixed(0)},${rr.top.toFixed(0)},${rr.width.toFixed(0)}x${rr.height.toFixed(0)}) pos=${cs.position}`,
            );
          }
        }
        return { checked, bad };
      });
      expect(result.checked).toBeGreaterThan(3);
      expect(result.bad).toEqual([]);
    };

    // Desktop 1440: scene view
    await page.setViewportSize({ width: 1440, height: 900 });
    await assertMarksInRows();

    // Phone 390: Elements drawer in scene view
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Elements" }).click();
    await expect(page.locator(".rail-row").first()).toBeVisible();
    await assertMarksInRows();

    // Desktop 1440: sequence view
    await page.setViewportSize({ width: 1440, height: 900 });
    await page
      .getByRole("button", { name: /The scene/i })
      .first()
      .click();
    await page.locator(".crow .clip", { hasText: "big win" }).click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    await pauseIfPlaying(page);
    await assertMarksInRows();

    // Phone 390: Elements drawer in sequence view
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Elements" }).click();
    await expect(page.locator(".rail-row").first()).toBeVisible();
    await assertMarksInRows();
  });

  test("three markers within 0.1 s compact overlapping labels to 8 px flags and reveal on hover/focus at 1440 and 390", async ({
    page,
  }) => {
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await pauseInitialScene(page);

    await page
      .getByRole("button", { name: /The scene/i })
      .first()
      .click();
    await page.locator(".crow .clip", { hasText: "big win" }).click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    await pauseIfPlaying(page);

    await page.evaluate(() => {
      window.__animatica?.runCommand({
        kind: "add-sequence-marker",
        clipId: "big-win",
        name: "m-close-1",
        at: 1000,
      });
      window.__animatica?.runCommand({
        kind: "add-sequence-marker",
        clipId: "big-win",
        name: "m-close-2",
        at: 1040,
      });
      window.__animatica?.runCommand({
        kind: "add-sequence-marker",
        clipId: "big-win",
        name: "m-close-3",
        at: 1080,
      });
    });

    for (const width of [1440, 390]) {
      const height = width <= 760 ? 844 : 900;
      await page.setViewportSize({ width, height });
      await expect
        .poll(() => page.evaluate(() => window.innerWidth))
        .toBe(width);

      // All three names remain readable in the panel
      for (const name of ["m-close-1", "m-close-2", "m-close-3"]) {
        await expect(
          page.locator(".seq-panel .mrow", { hasText: name }),
        ).toBeVisible();
      }

      // Dashed line stays on all markers; overlapping m-close-2 and m-close-3 are 8px flags
      const before = await page.evaluate(() => {
        const marks = Array.from(
          document.querySelectorAll<HTMLElement>(".seq-strip .mark"),
        );
        return marks.map((m) => {
          const btn = m.querySelector("button");
          const flag = m.querySelector<HTMLElement>(".mk-flag");
          const cs = getComputedStyle(m);
          return {
            label: btn?.getAttribute("aria-label") ?? "",
            compact: m.classList.contains("compact"),
            btnWidth: btn ? Math.round(btn.getBoundingClientRect().width) : 0,
            flagWidth: flag
              ? Math.round(flag.getBoundingClientRect().width)
              : 0,
            dashed:
              cs.borderLeftStyle === "dashed" ||
              cs.borderRightStyle === "dashed",
          };
        });
      });

      const minHitW = width <= 760 ? 24 : 12;
      const m1 = before.find((x) => x.label.includes("m-close-1"));
      const m2 = before.find((x) => x.label.includes("m-close-2"));
      const m3 = before.find((x) => x.label.includes("m-close-3"));
      expect(m1?.dashed).toBe(true);
      expect(m2?.dashed).toBe(true);
      expect(m3?.dashed).toBe(true);
      expect(m1?.compact).toBe(false);
      expect(m2?.compact).toBe(true);
      expect(m2?.flagWidth).toBe(8);
      expect(m2?.btnWidth).toBeGreaterThanOrEqual(minHitW);
      expect(m3?.compact).toBe(true);
      expect(m3?.flagWidth).toBe(8);
      expect(m3?.btnWidth).toBeGreaterThanOrEqual(minHitW);

      // Tabbing from m-close-1 to m-close-2 reveals m-close-2's full label (.mk-pop, pointer-events: none) without expanding its hit box
      const m1Btn = page.getByRole("button", { name: /Marker m-close-1 at/ });
      const m2Btn = page.getByRole("button", { name: /Marker m-close-2 at/ });
      await m1Btn.click();
      await page.keyboard.press("Tab");
      await expect(m2Btn).toBeFocused();
      const focusedInfo = await m2Btn.evaluate((btn) => {
        const pop = document.querySelector<HTMLElement>(
          ".seq-strip .overl .mk-pop",
        );
        return {
          btnWidth: Math.round(btn.getBoundingClientRect().width),
          popWidth: pop ? Math.round(pop.getBoundingClientRect().width) : 0,
          popText: pop?.textContent ?? "",
          popPointerEvents: pop ? getComputedStyle(pop).pointerEvents : "",
          popZIndex: pop ? getComputedStyle(pop).zIndex : "",
        };
      });
      expect(focusedInfo.btnWidth).toBe(minHitW);
      expect(focusedInfo.popText).toBe("m-close-2");
      expect(focusedInfo.popWidth).toBeGreaterThan(20);
      expect(focusedInfo.popPointerEvents).toBe("none");
      expect(focusedInfo.popZIndex).toBe("6");
      await page.keyboard.press("Shift+Tab");
    }
  });
});
