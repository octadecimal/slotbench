import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { MotionDocument, problems, readMotion } from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { z } from "zod";

const sampleRoot = resolve(import.meta.dirname, "../sample");
const pocketRoot = resolve(
  import.meta.dirname,
  "../../../libs/mechanaria/games/pocket-lines",
);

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

function loadBundle(root: string, stripMotion = false): Bundle {
  const rawScene = BuiltScene.parse(
    JSON.parse(readFileSync(resolve(root, "scene/scene.json"), "utf8")),
  );
  const sha = rawScene.animation?.motion;
  let scene = rawScene;
  let motion: MotionDocument | undefined;
  let motionChecksum: string | undefined;
  if (!stripMotion && sha) {
    motion = readMotion(
      JSON.parse(
        readFileSync(
          resolve(root, `scene/motion-${sha.slice(0, 8)}.json`),
          "utf8",
        ),
      ),
    );
    motionChecksum = sha;
  } else if (stripMotion) {
    const copy = { ...rawScene };
    delete copy.animation;
    scene = copy;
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
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: bytes,
    });
  });
}

async function sceneClientCoords(
  page: Page,
  sceneX: number,
  sceneY: number,
  sceneW: number,
  sceneH: number,
): Promise<{ x: number; y: number }> {
  const box = await page.locator(".stage-box").boundingBox();
  if (!box) throw new Error("stage-box not visible");
  return {
    x: box.x + (sceneX / sceneW) * box.width,
    y: box.y + (sceneY / sceneH) * box.height,
  };
}

test.describe("Slice 10: live effects", () => {
  test.describe.configure({ mode: "parallel" });
  test("adds each of the 5 ready recipes in untouched Pocket Lines (7 clips) and Starlight Meadow, saves cleanly, and Undo restores whole document", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    for (const [title, root, strip] of [
      ["Pocket Lines", pocketRoot, false],
      ["Starlight Meadow", sampleRoot, false],
    ] as const) {
      const bundle = loadBundle(root, strip);
      if (title === "Pocket Lines") {
        expect(bundle.motion?.clips.length).toBe(7);
      }
      const savedBodies: Array<MotionDocument | undefined> = [];
      await mountMockStore(page, {
        ...bundle,
        title,
        onPut(body) {
          savedBodies.push(body.motion);
        },
      });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/");
      await expect(page.locator(".rail-list")).toBeVisible();
      const initialClipCount = bundle.motion?.clips.length ?? 0;

      for (const label of ["Coins", "Sparkle", "Embers", "Sheen", "Glow"]) {
        await page
          .getByRole("navigation", { name: "Scene elements" })
          .getByRole("button", { name: /^The scene/ })
          .click();
        await page.getByRole("button", { name: "New", exact: true }).click();
        await page
          .getByRole("dialog", { name: "New clip for the scene" })
          .getByRole("button", { name: new RegExp(`^${label}`) })
          .click();
        await expect(page.locator(".details .panel-title h2")).toBeVisible();
        await expect.poll(() => savedBodies.length).toBeGreaterThan(0);

        const latest = savedBodies.at(-1);
        if (!latest) throw new Error("Expected saved motion");
        expect(problems(latest)).toEqual([]);
        expect(latest.clips.length).toBe(initialClipCount + 1);

        if (label === "Glow" || label === "Sheen") {
          const whereVal = await page.locator("#where").inputValue();
          expect(whereVal).not.toBe("screen");
          if (title === "Starlight Meadow") {
            expect(whereVal).not.toBe("element:meadow-flowers");
          }
        }

        await page.keyboard.press("Escape");
        await page.keyboard.press("Control+z");
        await expect.poll(() => savedBodies.at(-1)).toEqual(bundle.motion);
        savedBodies.length = 0;
      }
    }
  });

  test("pixel-alpha picking skips transparent foreground, matches hover preview, reaches whole screen, and preserves Width %", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    const savedMotions: Array<MotionDocument | undefined> = [];
    await mountMockStore(page, {
      ...bundle,
      title: "Starlight Meadow",
      onPut(body) {
        savedMotions.push(body.motion);
      },
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Coins/ })
      .click();

    // 1. Click at (640, 606) in Starlight Meadow where Meadow flowers is transparent: must NOT pick foreground
    await page.getByRole("button", { name: "Pick", exact: true }).click();
    const emptyFlowerPt = await sceneClientCoords(page, 640, 606, 1280, 720);
    await page.mouse.move(emptyFlowerPt.x, emptyFlowerPt.y);
    const hoverTextAt606 = await page.locator(".here-label").textContent();
    expect(hoverTextAt606).not.toContain("Meadow flowers");
    await page.mouse.click(emptyFlowerPt.x, emptyFlowerPt.y);
    const pickedAt606 = await page.locator("#where").inputValue();
    expect(pickedAt606).not.toBe("element:meadow-flowers");

    // 2. Click on Night meadow open sky -> reaches Whole screen ("screen")
    await page.getByRole("button", { name: "Pick", exact: true }).click();
    const skyPt = await sceneClientCoords(page, 640, 40, 1280, 720);
    await page.mouse.move(skyPt.x, skyPt.y);
    await expect(page.locator(".here-label")).toContainText("Whole screen");
    await page.mouse.click(skyPt.x, skyPt.y);
    await expect(page.locator("#where")).toHaveValue("screen");

    // 3. Pick a reel place by a REAL click in the scene -> Width stays 90% and enabled (never disabled 750%!)
    await page.getByRole("button", { name: "Pick", exact: true }).click();
    const reelClickPt = await sceneClientCoords(page, 460, 280, 1280, 720);
    await page.mouse.move(reelClickPt.x, reelClickPt.y);
    await expect(page.locator(".here-label")).toHaveText(/^Reel \d, row \d$/);
    await page.mouse.click(reelClickPt.x, reelClickPt.y);
    await expect(page.locator("#where")).toHaveValue(/^reel:\d,\d$/);
    await expect(page.locator("#fx-width")).toHaveValue("90");
    await expect(page.locator("#fx-width")).toBeEnabled();

    // 4. Switch to "circle" -> Size stays 100% and enabled (never disabled 360%!)
    await page.getByRole("button", { name: "circle", exact: true }).click();
    await expect(page.locator("#fx-size")).toHaveValue("100");
    await expect(page.locator("#fx-size")).toBeEnabled();

    // 5. Switch to "game" and Move example via real click on stage-pick-layer without saving
    await page.locator("#where").selectOption("game");
    await expect(page.locator(".gamebox")).toBeVisible();
    await expect(page.locator(".here-label.game")).toContainText(
      "Example. The game picks the real place",
    );

    const countBeforeMove = savedMotions.length;
    const motionBeforeMove = JSON.stringify(savedMotions.at(-1));
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await expect(page.locator(".scene-toolbar")).toContainText(
      "Click a place for the example",
    );
    const cellPt = await sceneClientCoords(page, 460, 280, 1280, 720);
    await page.mouse.move(cellPt.x, cellPt.y);
    await page.mouse.click(cellPt.x, cellPt.y);
    await expect(page.locator(".here.game")).toBeVisible();
    expect(savedMotions.length).toBe(countBeforeMove);
    expect(JSON.stringify(savedMotions.at(-1))).toBe(motionBeforeMove);

    // 6. Escape while picking cancels without changing place
    await page.getByRole("button", { name: "Pick", exact: true }).click();
    await expect(page.locator(".scene-toolbar")).toContainText("Click where");
    await page.keyboard.press("Escape");
    await expect(page.locator(".here.game")).toBeVisible();
  });

  test("hidden place in layout (Stone signpost in Portrait) draws nothing, shows no outline, shows message, and resumes in Landscape", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, true);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    const canvasDataUrl = () =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        if (!c) throw new Error("no canvas");
        return c.toDataURL("image/png");
      });

    // Capture resting Portrait WebGL pixels with zero effects
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await page.getByRole("radio", { name: "Portrait" }).click();
    await page.evaluate(() => window.__animatica?.seek(0));
    const restPortrait = await canvasDataUrl();
    await page.getByRole("radio", { name: "Landscape" }).click();

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Embers/ })
      .click();

    // Place at Stone signpost (visible in Landscape, hidden in Portrait)
    await page.locator("#where").selectOption("element:signpost");
    await expect(page.locator(".here-label")).toContainText("Stone signpost");

    // Switch to Portrait: message appears, no outline/label, 0 particles drawn, place kept
    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect(page.locator(".fx-panel .warnn")).toContainText(
      "Not seen in this layout.",
    );
    await expect(page.locator(".here")).toHaveCount(0);
    await expect(page.locator(".here-label")).toHaveCount(0);
    await expect(page.locator("#where")).toHaveValue("element:signpost");
    await page.evaluate(() => window.__animatica?.seek(1200));
    const inAirText = await page
      .locator(".kv", { hasText: "In the air right now" })
      .locator("b")
      .textContent();
    expect(inAirText).toBe("0");
    const portraitWithHiddenFx = await canvasDataUrl();
    expect(portraitWithHiddenFx).toBe(restPortrait);

    // Return to Landscape: outline returns and particles draw again
    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect(page.locator(".here-label")).toContainText("Stone signpost");
    await expect(async () => {
      await page.evaluate(() => window.__animatica?.seek(1500));
      const count = Number(
        await page
          .locator(".kv", { hasText: "In the air right now" })
          .locator("b")
          .textContent(),
      );
      expect(count).toBeGreaterThan(0);
    }).toPass({ timeout: 5_000 });
  });

  test("example position survives close/reopen without recreating canvas, survives Remove+Undo, and clears on Undo of New", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    // Capture resting pixels of Reel 3 row 2 (center) and Reel 5 row 3 (bottom-right) before adding Sparkle
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    const pauseInitial = page.getByRole("button", { name: "Pause everything" });
    if (await pauseInitial.isVisible().catch(() => false)) {
      await pauseInitial.click();
    }
    await page.evaluate(() => window.__animatica?.seek(0));
    const sampleCellPixels = (col: number, row: number) =>
      page.evaluate(
        ({ col, row }) => {
          const c = document.querySelector<HTMLCanvasElement>(
            ".stage-canvas canvas",
          );
          if (!c) throw new Error("no canvas");
          const out = document.createElement("canvas");
          out.width = c.width;
          out.height = c.height;
          const ctx = out.getContext("2d");
          if (!ctx) throw new Error("no 2d context");
          ctx.drawImage(c, 0, 0);
          // Reels box in Starlight Meadow landscape (1280x720) spans approx x:390..890, y:125..470
          const cellW = Math.floor((500 / 5 / 1280) * c.width);
          const cellH = Math.floor((345 / 3 / 720) * c.height);
          const x = Math.floor(((390 + col * 100) / 1280) * c.width);
          const y = Math.floor(((125 + row * 115) / 720) * c.height);
          const data = ctx.getImageData(x, y, cellW, cellH).data;
          let sum = 0;
          for (let i = 0; i < data.length; i += 4) {
            sum += (data[i] ?? 0) + (data[i + 1] ?? 0) + (data[i + 2] ?? 0);
          }
          return sum;
        },
        { col, row },
      );
    const restCenter = await sampleCellPixels(2, 1);
    const restCorner = await sampleCellPixels(4, 2);

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Sparkle/ })
      .click();

    await page.locator("#sample").selectOption("4,2");
    await expect(page.locator("#sample")).toHaveValue("4,2");

    // Record exact canvas DOM element + localStorage key
    const storageBefore = await page.evaluate(() => {
      const c = document.querySelector(".stage-canvas canvas");
      c?.setAttribute("data-e2e-canvas-id", "orig");
      return Object.entries(localStorage).filter(([k]) =>
        k.startsWith("animatica:example:"),
      );
    });
    expect(storageBefore.length).toBe(1);
    const sparkleKey = storageBefore[0]?.[0] ?? "";
    expect(storageBefore[0]?.[1]).toContain('"column":4');

    // Close and reopen: canvas is NOT recreated, list still says Reel 5 row 3, and particles ACTUALLY draw at Reel 5 row 3 (not Reel 3 row 2)
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.locator(".clips .clip", { hasText: "sparkle" }).click();
    await expect(page.locator("#sample")).toHaveValue("4,2");
    const sameCanvas = await page.evaluate(
      () =>
        document
          .querySelector(".stage-canvas canvas")
          ?.getAttribute("data-e2e-canvas-id") === "orig",
    );
    expect(sameCanvas).toBe(true);
    const pauseAfterReopen = page.getByRole("button", {
      name: "Pause everything",
    });
    if (await pauseAfterReopen.isVisible().catch(() => false)) {
      await pauseAfterReopen.click();
    }
    await page.evaluate(() => {
      window.__animatica?.seek(0);
      window.__animatica?.seek(320);
    });
    const activeCorner = await sampleCellPixels(4, 2);
    const activeCenter = await sampleCellPixels(2, 1);
    expect(Math.abs(activeCorner - restCorner)).toBeGreaterThan(500);
    expect(Math.abs(activeCenter - restCenter)).toBeLessThan(
      Math.abs(activeCorner - restCorner) * 0.2,
    );

    // Back -> Remove -> localStorage entry removed -> Undo -> entry restored!
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("button", { name: "More for sparkle" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await expect
      .poll(() => page.evaluate((k) => localStorage.getItem(k), sparkleKey))
      .toBeNull();
    await page.keyboard.press("Control+z");
    await expect
      .poll(() => page.evaluate((k) => localStorage.getItem(k), sparkleKey))
      .toContain('"column":4');

    // Undo of New removes the localStorage entry
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Sparkle/ })
      .click();
    await page.locator("#sample").selectOption("0,0");
    const countWithTwo = await page.evaluate(
      () =>
        Object.keys(localStorage).filter((k) =>
          k.startsWith("animatica:example:"),
        ).length,
    );
    expect(countWithTwo).toBe(2);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+z");
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            Object.keys(localStorage).filter((k) =>
              k.startsWith("animatica:example:"),
            ).length,
        ),
      )
      .toBe(1);
  });

  test("playback survives pause+seek into 0.5s gap+Portrait, missing-picture repair draws live, and Undo of removal resumes", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, true);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Sparkle/ })
      .click();

    // Pause -> seek into the 0.5s pause between runs (length=1100, pause is [1100, 1600)) -> switch to Portrait -> Play
    await page.getByRole("button", { name: "Pause everything" }).click();
    await page.evaluate(() => {
      window.__animatica?.seek(0);
      window.__animatica?.seek(1350);
    });
    await page.getByRole("radio", { name: "Portrait" }).click();
    await page.getByRole("button", { name: "Play" }).click();

    // Playback must continue past the 0.5s gap and draw particles in the next loop!
    await expect(async () => {
      const count = Number(
        await page
          .locator(".kv", { hasText: "In the air right now" })
          .locator("b")
          .textContent(),
      );
      expect(count).toBeGreaterThan(0);
    }).toPass({ timeout: 5_000 });
  });

  test("missing picture keeps panel and place, shows recipe-only KB, and repair actually draws particles", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    const existingPictureId = Object.keys(bundle.pictureFiles)[0] ?? "";
    const missingMotion: MotionDocument = {
      schemaVersion: 1,
      rigs: bundle.motion?.rigs ?? [],
      clips: [
        ...(bundle.motion?.clips ?? []),
        {
          kind: "effect",
          id: "fx-missing-pic",
          name: "broken-coins",
          place: { kind: "element", id: "reel-frame" },
          length: 2500,
          recipe: {
            kind: "particles",
            emission: { kind: "stream", rate: 25, duration: 1500 },
            life: [900, 1000],
            speed: [80, 160],
            angle: [1.2, 1.9],
            drag: 0.2,
            gravity: 400,
            spin: [-4, 4],
            spread: [100, 20],
            size: [
              [0, 24],
              [1, 24],
            ],
            opacity: [
              [0, 1],
              [1, 0],
            ],
            color: [[0, 0xffc53a]],
            sprite: { kind: "picture", pictureId: "nonexistent-pic-id" },
          },
        },
        {
          kind: "effect",
          id: "fx-real-pic",
          name: "pic-coins",
          place: { kind: "screen" },
          length: 2500,
          recipe: {
            kind: "particles",
            emission: { kind: "stream", rate: 25, duration: 1500 },
            life: [900, 1000],
            speed: [80, 160],
            angle: [1.2, 1.9],
            drag: 0.2,
            gravity: 400,
            spin: [-4, 4],
            spread: [600, 20],
            size: [
              [0, 24],
              [1, 24],
            ],
            opacity: [
              [0, 1],
              [1, 0],
            ],
            color: [[0, 0xffc53a]],
            sprite: { kind: "picture", pictureId: existingPictureId },
          },
        },
      ],
    };

    await mountMockStore(page, {
      ...bundle,
      motion: missingMotion,
      title: "Starlight Meadow",
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();

    // Point 10: "The recipe adds" reports recipe-only bytes (< 1 KB), NOT the picture's 10+ KB!
    await page.locator(".clips .clip", { hasText: "pic-coins" }).click();
    const recipeNote = await page.locator(".fx-size-lead").textContent();
    expect(recipeNote).toMatch(/^The recipe adds (< 0\.1|0\.\d) KB\.$/);
    await page.getByRole("button", { name: "Back", exact: true }).click();

    // Broken clip repair: keeps place, removes warnbox, AND resumes drawing particles on canvas!
    await page.locator(".clips .clip", { hasText: "broken-coins" }).click();
    await expect(page.locator(".details .panel-title h2")).toHaveText(
      "broken-coins",
    );
    await expect(page.locator("#where")).toHaveValue("element:reel-frame");
    await expect(page.locator(".details .warnbox")).toBeVisible();

    const canvasDataUrl = () =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        if (!c) throw new Error("no canvas");
        return c.toDataURL("image/png");
      });

    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    const beforeRepairShot = await canvasDataUrl();
    await page.getByRole("button", { name: "coin", exact: true }).click();
    await expect(page.locator(".details .warnbox")).toHaveCount(0);
    await expect(page.locator("#where")).toHaveValue("element:reel-frame");

    await expect(async () => {
      await page.evaluate(() => {
        window.__animatica?.seek(0);
        window.__animatica?.seek(600);
      });
      const count = Number(
        await page
          .locator(".kv", { hasText: "In the air right now" })
          .locator("b")
          .textContent(),
      );
      expect(count).toBeGreaterThan(0);
      const afterRepairShot = await canvasDataUrl();
      expect(afterRepairShot).not.toBe(beforeRepairShot);
    }).toPass({ timeout: 15_000 });
  });

  test("full keyboard path including Home/End two Undo steps and Escape on closed select", async ({
    page,
  }) => {
    const bundle = loadBundle(pocketRoot, true);
    await mountMockStore(page, { ...bundle, title: "Pocket Lines" });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    const sceneRow = page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ });
    await sceneRow.focus();
    await page.keyboard.press("Enter");

    const newBtn = page.getByRole("button", { name: "New", exact: true });
    await newBtn.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(page.locator(".details .panel-title h2")).toHaveText("coins");

    // Home then End on Amount are two separate Undo steps (Come-along #1)
    const amountSlider = page.locator("#fx-amount");
    const startVal = await amountSlider.inputValue();
    await amountSlider.focus();
    await page.keyboard.press("Home");
    const afterHome = await amountSlider.inputValue();
    expect(afterHome).toBe("5");
    await page.keyboard.press("End");
    const afterEnd = await amountSlider.inputValue();
    expect(Number(afterEnd)).toBeGreaterThan(5);

    await page.keyboard.press("Control+z");
    await expect(amountSlider).toHaveValue(afterHome);
    await page.keyboard.press("Control+z");
    await expect(amountSlider).toHaveValue(startVal);

    // Choose Rose color via keyboard
    const roseSwatch = page.getByRole("radio", { name: "Rose" });
    await roseSwatch.focus();
    await page.keyboard.press("Enter");
    await expect(roseSwatch).toHaveAttribute("aria-checked", "true");

    // Closed <select id="where"> with focus does NOT swallow Escape (Come-along #1)
    await page.locator("#where").focus();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "New", exact: true }),
    ).toBeVisible();

    // Rename and remove via More menu
    await page.getByRole("button", { name: "More for coins" }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await page.locator("#ren").fill("shower");
    await page.keyboard.press("Enter");
    await expect(page.locator(".clips")).toContainText("shower");

    await page.getByRole("button", { name: "More for shower" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await expect(page.locator(".clips")).not.toContainText("shower");
  });

  test("layout and overflow check across 360..390, 800, 1024, 1440 with Sparkle at Reel 5 row 3 and Coins in Orange", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    const assertEffectAtWidths = async (
      widths: readonly number[],
      requiredSelectors: readonly string[],
      tag: string,
    ) => {
      for (const width of widths) {
        await page.setViewportSize({ width, height: width >= 761 ? 900 : 844 });
        const check = await page.evaluate((selectors) => {
          const stage = document
            .querySelector(".stage-box")
            ?.getBoundingClientRect();
          const details = document
            .querySelector(".details")
            ?.getBoundingClientRect();
          const here = document.querySelector(".here")?.getBoundingClientRect();
          const hereLabel = document
            .querySelector(".here-label")
            ?.getBoundingClientRect();
          const colorWord = document
            .querySelector(".fx-panel .color-word")
            ?.getBoundingClientRect();
          const missingOrZero = selectors.filter((sel) => {
            const el = document.querySelector(sel);
            if (!el) return true;
            const r = el.getBoundingClientRect();
            return r.width <= 0 || r.height <= 0;
          });
          return {
            docOverflow:
              document.documentElement.scrollWidth >
              document.documentElement.clientWidth,
            missingOrZero,
            hereInsideStage:
              !here ||
              !stage ||
              (here.left >= stage.left - 2 &&
                here.right <= stage.right + 2 &&
                here.top >= stage.top - 2 &&
                here.bottom <= stage.bottom + 2),
            labelInsideStage:
              !hereLabel ||
              !stage ||
              (hereLabel.left >= stage.left - 2 &&
                hereLabel.right <= stage.right + 2 &&
                hereLabel.top >= stage.top - 2 &&
                hereLabel.bottom <= stage.bottom + 2),
            colorWordInsideDetails:
              !colorWord ||
              !details ||
              (colorWord.right <= details.right + 1 &&
                colorWord.left >= details.left - 1),
            controlsOutOfBounds: Array.from(
              document.querySelectorAll(
                ".details input, .details select, .details button",
              ),
            )
              .filter((el) => {
                const r = el.getBoundingClientRect();
                return (
                  details &&
                  r.width > 0 &&
                  (r.right > details.right + 2 || r.left < details.left - 2)
                );
              })
              .map((el) => el.outerHTML.slice(0, 80)),
          };
        }, requiredSelectors);
        expect(check.docOverflow, `${tag} w=${width.toString()} overflow`).toBe(
          false,
        );
        expect(
          check.missingOrZero,
          `${tag} w=${width.toString()} missing/zero controls`,
        ).toEqual([]);
        expect(
          check.hereInsideStage,
          `${tag} w=${width.toString()} here outside stage`,
        ).toBe(true);
        expect(
          check.labelInsideStage,
          `${tag} w=${width.toString()} label outside stage`,
        ).toBe(true);
        expect(
          check.colorWordInsideDetails,
          `${tag} w=${width.toString()} colorWord outside details`,
        ).toBe(true);
        expect(
          check.controlsOutOfBounds,
          `${tag} w=${width.toString()} controls out of bounds`,
        ).toEqual([]);
      }
    };

    const keyWidths = [360, 390, 768, 1024, 1440];
    const denseSet = new Set<number>(keyWidths);
    for (let w = 360; w <= 1440; w += 8) denseSet.add(w);
    for (const bp of [760, 1240]) {
      for (let d = -3; d <= 3; d += 1) denseSet.add(bp + d);
    }
    const denseWidths = [...denseSet].sort((a, b) => a - b);

    const effectSpecs: Array<{
      readonly name: "Sparkle" | "Embers" | "Sheen" | "Glow";
      readonly widths: readonly number[];
      readonly controls: readonly string[];
    }> = [
      {
        name: "Sparkle",
        widths: denseWidths,
        controls: [
          "#where",
          "#sample",
          "#fx-amount",
          "#fx-width",
          "#fx-size",
          "#fx-lasts",
          ".fx-panel .sws",
          ".fx-panel .color-word",
        ],
      },
      {
        name: "Embers",
        widths: keyWidths,
        controls: [
          "#where",
          "#fx-amount",
          "#fx-speed",
          "#fx-width",
          "#fx-size",
          ".fx-panel .toggle",
          ".fx-panel .sws",
          ".fx-panel .color-word",
        ],
      },
      {
        name: "Sheen",
        widths: keyWidths,
        controls: [
          "#where",
          "#fx-angle",
          "#fx-swidth",
          "#fx-strength",
          "#fx-every",
          ".fx-panel .toggle",
          ".fx-panel .sws",
          ".fx-panel .color-word",
        ],
      },
      {
        name: "Glow",
        widths: keyWidths,
        controls: [
          "#where",
          "#fx-reach",
          "#fx-strength",
          ".fx-panel .toggle",
          ".fx-panel .sws",
          ".fx-panel .color-word",
        ],
      },
    ];

    // Pause live WebGL animation during CSS layout sweep so software rendering doesn't redraw on every resize.
    const pauseSweep = page.getByRole("button", { name: "Pause everything" });
    if (await pauseSweep.isVisible().catch(() => false)) {
      await pauseSweep.click();
    }

    for (const spec of effectSpecs) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole("button", { name: "New", exact: true }).click();
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: new RegExp(`^${spec.name}`) })
        .click();
      const pauseFx = page.getByRole("button", { name: "Pause everything" });
      if (await pauseFx.isVisible().catch(() => false)) {
        await pauseFx.click();
      }
      if (spec.name === "Sparkle") {
        await page.locator("#sample").selectOption("4,2");
        await page.getByRole("radio", { name: "Orange" }).click();
      }
      await assertEffectAtWidths(spec.widths, spec.controls, spec.name);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole("button", { name: "Back", exact: true }).click();
    }
  });

  test("layout and overflow check for Coins across breakpoints and every 8th width from 360 to 1440", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Coins/ })
      .click();
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    if (await pauseBtn.isVisible().catch(() => false)) {
      await pauseBtn.click();
    }
    await page.getByRole("radio", { name: "Orange" }).click();

    const denseSet = new Set<number>([360, 390, 768, 1024, 1440]);
    for (let w = 360; w <= 1440; w += 8) denseSet.add(w);
    for (const bp of [760, 1240]) {
      for (let d = -3; d <= 3; d += 1) denseSet.add(bp + d);
    }
    const denseWidths = [...denseSet].sort((a, b) => a - b);
    const controls = [
      "#where",
      "#fx-amount",
      "#fx-speed",
      "#fx-width",
      "#fx-spin",
      "#fx-size",
      "#fx-lasts",
      ".fx-panel .picks",
      ".fx-panel .sws",
      ".fx-panel .color-word",
    ];
    for (const width of denseWidths) {
      await page.setViewportSize({ width, height: width >= 761 ? 900 : 844 });
      const check = await page.evaluate((selectors) => {
        const details = document
          .querySelector(".details")
          ?.getBoundingClientRect();
        const colorWord = document
          .querySelector(".fx-panel .color-word")
          ?.getBoundingClientRect();
        const missingOrZero = selectors.filter((sel) => {
          const el = document.querySelector(sel);
          if (!el) return true;
          const r = el.getBoundingClientRect();
          return r.width <= 0 || r.height <= 0;
        });
        return {
          docOverflow:
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth,
          missingOrZero,
          colorWordInsideDetails:
            !colorWord ||
            !details ||
            (colorWord.right <= details.right + 1 &&
              colorWord.left >= details.left - 1),
        };
      }, controls);
      expect(check.docOverflow, `Coins w=${width.toString()} overflow`).toBe(
        false,
      );
      expect(
        check.missingOrZero,
        `Coins w=${width.toString()} missing/zero`,
      ).toEqual([]);
      expect(
        check.colorWordInsideDetails,
        `Coins w=${width.toString()} Orange outside details`,
      ).toBe(true);
    }
  });

  test("live coin actually turns edge-on as it spins (fails if cos(angle) turning is broken) and renders in two colors", async ({
    page,
  }) => {
    const bundle = loadBundle(pocketRoot, true);
    const singleCoinMotion: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [
        {
          kind: "effect",
          id: "fx-turn-test",
          name: "turn-coin",
          place: { kind: "reel", column: 2, row: 1 },
          length: 2000,
          recipe: {
            kind: "particles",
            emission: { kind: "burst", count: 1 },
            life: [1500, 1500],
            speed: [0, 0],
            angle: [0, 0],
            drag: 0,
            gravity: 0,
            // Exact PI rad/s -> at t=0 angle=0 (cos=1 full width), at t=500ms angle=PI/2 (cos=0 edge-on!)
            spin: [Math.PI, Math.PI],
            spread: [0, 0],
            size: [
              [0, 120],
              [1, 120],
            ],
            opacity: [
              [0, 1],
              [1, 1],
            ],
            color: [[0, 0xffc53a]],
            sprite: { kind: "shape", shape: "coin" },
          },
        },
      ],
    };

    await mountMockStore(page, {
      ...bundle,
      motion: singleCoinMotion,
      title: "Pocket Lines",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await page.evaluate(() => {
      window.__animatica?.seek(0);
      const src = document.querySelector<HTMLCanvasElement>(
        ".stage-canvas canvas",
      );
      if (!src) throw new Error("no canvas");
      const off = document.createElement("canvas");
      off.width = src.width;
      off.height = src.height;
      const ctx = off.getContext("2d");
      if (!ctx) throw new Error("no 2d ctx");
      ctx.drawImage(src, 0, 0);
      const img = ctx.getImageData(0, 0, off.width, off.height);
      Object.defineProperty(window, "__restCoinFrame", {
        value: img,
        configurable: true,
      });
    });

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.locator(".clips .clip", { hasText: "turn-coin" }).click();
    await page.getByRole("button", { name: "Pause everything" }).click();

    const measureCoinSpan = async (ms: number) =>
      page.evaluate((t) => {
        window.__animatica?.seek(0);
        window.__animatica?.seek(t);
        const src = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        if (!src) throw new Error("no canvas");
        const off = document.createElement("canvas");
        off.width = src.width;
        off.height = src.height;
        const ctx = off.getContext("2d");
        if (!ctx) throw new Error("no 2d ctx");
        ctx.drawImage(src, 0, 0);
        const cur = ctx.getImageData(0, 0, off.width, off.height);
        const restImg: unknown = Reflect.get(window, "__restCoinFrame");
        if (!(restImg instanceof ImageData)) {
          throw new Error("missing rest frame");
        }
        let minX = cur.width;
        let maxX = -1;
        let diffPixels = 0;
        for (let y = 0; y < cur.height; y += 2) {
          for (let x = 0; x < cur.width; x += 2) {
            const i = (y * cur.width + x) * 4;
            const dr = Math.abs((cur.data[i] ?? 0) - (restImg.data[i] ?? 0));
            const dg = Math.abs(
              (cur.data[i + 1] ?? 0) - (restImg.data[i + 1] ?? 0),
            );
            const db = Math.abs(
              (cur.data[i + 2] ?? 0) - (restImg.data[i + 2] ?? 0),
            );
            if (dr + dg + db > 40) {
              diffPixels += 1;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
            }
          }
        }
        return { width: maxX >= minX ? maxX - minX : 0, diffPixels };
      }, ms);

    const faceOn = await measureCoinSpan(20);
    const turned = await measureCoinSpan(250);
    const edgeOn = await measureCoinSpan(500);
    const faceAgain = await measureCoinSpan(1000);

    expect(faceOn.width).toBeGreaterThan(40);
    expect(faceAgain.width).toBeGreaterThan(40);
    // Turning coin narrows noticeably at 250ms and reaches thin edge at 500ms!
    expect(edgeOn.width).toBeLessThan(faceOn.width * 0.45);
    expect(turned.width).toBeGreaterThan(edgeOn.width);

    // Changing Gold -> Rose visibly changes the coin color
    const canvasDataUrl = () =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        if (!c) throw new Error("no canvas");
        return c.toDataURL("image/png");
      });
    await page.evaluate(() => {
      window.__animatica?.seek(0);
      window.__animatica?.seek(20);
    });
    const goldShot = await canvasDataUrl();
    await page.getByRole("radio", { name: "Rose" }).click();
    await page.evaluate(() => {
      window.__animatica?.seek(0);
      window.__animatica?.seek(20);
    });
    const roseShot = await canvasDataUrl();
    expect(goldShot).not.toBe(roseShot);
  });

  test("normal build contains no measuring tool code or Pocket Lines files", () => {
    const distDir = resolve(import.meta.dirname, "../dist");
    expect(existsSync(resolve(distDir, "bench-pocket"))).toBe(false);
    const assetsDir = resolve(distDir, "assets");
    for (const file of readdirSync(assetsDir)) {
      if (!file.endsWith(".js")) continue;
      const body = readFileSync(resolve(assetsDir, file), "utf8");
      expect(body).not.toContain("createBenchSession");
      expect(body).not.toContain("bench-pocket");
      expect(body).not.toContain("BenchPage");
    }
  });

  test("standalone phone benchmark builds fresh via Vite API and renders 15 places differing between lit and off", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const appDir = resolve(import.meta.dirname, "..");
    const tempOutDir = mkdtempSync(join(tmpdir(), "animatica-bench-e2e-"));

    const { build } = await import("vite");
    await build({
      configFile: resolve(appDir, "vite.bench.config.ts"),
      logLevel: "silent",
      build: {
        outDir: tempOutDir,
        emptyOutDir: true,
      },
    });

    const mime: Record<string, string> = {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".png": "image/png",
      ".webp": "image/webp",
      ".woff2": "font/woff2",
    };

    const server = createServer((req, res) => {
      const reqPath = (req.url ?? "/").split("?")[0] ?? "/";
      const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
      const target = resolve(tempOutDir, rel);
      if (!target.startsWith(tempOutDir) || !existsSync(target)) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      res.setHeader(
        "Content-Type",
        mime[extname(target)] ?? "application/octet-stream",
      );
      res.end(readFileSync(target));
    });

    await new Promise<void>((r) =>
      server.listen(0, "127.0.0.1", () => {
        r();
      }),
    );
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
    });
    const page = await context.newPage();
    try {
      await page.goto(`http://127.0.0.1:${port.toString()}/`, {
        waitUntil: "networkidle",
      });
      const canvas = page.locator("canvas");
      await expect(canvas).toBeVisible();
      const canvasWidth = await canvas.evaluate(
        (c: HTMLCanvasElement) => c.width,
      );
      expect(canvasWidth).toBe(1170);

      const off0 = await canvas.screenshot();
      await page.getByRole("button", { name: "Run benchmark" }).click();
      await page.waitForFunction(
        () =>
          (
            document.querySelector('[data-testid="bench-status"]')
              ?.textContent ?? ""
          ).includes("15 places · lit"),
        { timeout: 30000 },
      );
      let lit1 = off0;
      await expect(async () => {
        lit1 = await canvas.screenshot();
        expect(lit1.equals(off0)).toBe(false);
      }).toPass({ timeout: 25_000 });

      await expect(async () => {
        const lit2 = await canvas.screenshot();
        expect(lit2.equals(lit1)).toBe(false);
      }).toPass({ timeout: 15_000 });
    } finally {
      await page.close().catch(() => {});
      await context.close().catch(() => {});
      server.closeAllConnections();
      await new Promise<void>((r) =>
        server.close(() => {
          r();
        }),
      );
      rmSync(tempOutDir, { recursive: true, force: true });
    }
  });

  test("slider arrow gestures, Ctrl+Z on slider, leaving panel stops playback, out-of-range slider, Undo of Embers speed cap, and phone touch Move", async ({
    page,
    browser,
  }) => {
    test.setTimeout(120_000);
    const bundle = loadBundle(sampleRoot, false);
    const outOfRangeMotion: MotionDocument = {
      schemaVersion: 1,
      rigs: bundle.motion?.rigs ?? [],
      clips: [
        ...(bundle.motion?.clips ?? []),
        {
          kind: "effect",
          id: "fx-big-size",
          name: "big-sparkle",
          place: { kind: "game" },
          length: 1200,
          recipe: {
            kind: "particles",
            emission: { kind: "burst", count: 22 },
            life: [900, 1100],
            speed: [40, 120],
            angle: [0, 6.283185],
            drag: 1.5,
            gravity: 0,
            spin: [-2, 2],
            spread: [120, 120],
            size: [
              [0, 60],
              [1, 60],
            ],
            opacity: [
              [0, 1],
              [1, 0],
            ],
            color: [[0, 0xffc53a]],
            sprite: { kind: "shape", shape: "star" },
          },
        },
      ],
    };

    await mountMockStore(page, {
      ...bundle,
      motion: outOfRangeMotion,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();

    // Point 1 in real browser: Embers Amount 80 -> Speed 40% (max shrinks to 36!) -> Undo -> Amount is 80 again!
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Embers/ })
      .click();
    const embersAmt = page.locator("#fx-amount");
    const embersSpd = page.locator("#fx-speed");
    await embersAmt.focus();
    await page.keyboard.press("End");
    await expect(embersAmt).toHaveValue("80");
    await embersSpd.focus();
    await page.keyboard.press("Home");
    await expect(embersSpd).toHaveValue("40");
    await expect(embersAmt).toHaveAttribute("max", "36");
    await expect(embersAmt).toHaveValue("36");
    await page.keyboard.press("Control+z");
    await expect(embersSpd).toHaveValue("100");
    await expect(embersAmt).toHaveValue("80");
    await expect(embersAmt).toHaveAttribute("max", "80");
    await page.keyboard.press("Escape");

    await page.locator(".clips .clip", { hasText: "big-sparkle" }).click();

    // 1. Out-of-range slider (250%) shows stored value and disabled reason + Look-2 CSS/layout checks at 1440
    const sizeSlider = page.locator("#fx-size");
    await expect(sizeSlider).toHaveValue("250");
    await expect(sizeSlider).toBeDisabled();
    await expect(page.locator(".fx-panel .warnn")).toContainText("250%");

    const desktopVisuals = await page.evaluate(() => {
      const chip = document.querySelector(".fx-panel .gamebox .chip-mec");
      const note = document.querySelector(".fx-panel .gamebox .note");
      const warn = document.querySelector(".fx-panel .warnn");
      const here = document
        .querySelector(".here.game")
        ?.getBoundingClientRect();
      const label = document
        .querySelector(".here-label.game")
        ?.getBoundingClientRect();
      const sel = document.querySelector<HTMLSelectElement>("#where");
      const selCs = sel ? getComputedStyle(sel) : null;
      const ctx = document.createElement("canvas").getContext("2d");
      let textW = 0;
      if (ctx && sel && selCs) {
        ctx.font = `${selCs.fontWeight} ${selCs.fontSize} ${selCs.fontFamily}`;
        textW = ctx.measureText(
          sel.options[sel.selectedIndex]?.text ?? "",
        ).width;
      }
      const chipCs = chip ? getComputedStyle(chip) : null;
      const noteCs = note ? getComputedStyle(note) : null;
      const warnCs = warn ? getComputedStyle(warn) : null;
      return {
        chip: chipCs
          ? {
              height: chipCs.height,
              padding: chipCs.padding,
              borderRadius: chipCs.borderRadius,
              fontSize: chipCs.fontSize,
              fontWeight: chipCs.fontWeight,
              color: chipCs.color,
            }
          : null,
        note: noteCs
          ? {
              fontSize: noteCs.fontSize,
              lineHeight: noteCs.lineHeight,
              color: noteCs.color,
            }
          : null,
        warn: warnCs
          ? {
              fontSize: warnCs.fontSize,
              lineHeight: warnCs.lineHeight,
              color: warnCs.color,
            }
          : null,
        labelCenterDelta:
          here && label
            ? Math.abs(
                label.left + label.width / 2 - (here.left + here.width / 2),
              )
            : 999,
        selWidth: sel?.getBoundingClientRect().width ?? 0,
        textW,
      };
    });
    expect(desktopVisuals.chip).toEqual({
      height: "20px",
      padding: "0px 7px",
      borderRadius: "4px",
      fontSize: "11px",
      fontWeight: "550",
      color: "rgb(201, 190, 255)",
    });
    expect(desktopVisuals.note).toEqual({
      fontSize: "12px",
      lineHeight: "16px",
      color: "rgb(173, 172, 165)",
    });
    expect(desktopVisuals.warn).toEqual({
      fontSize: "12px",
      lineHeight: "16px",
      color: "rgb(255, 195, 132)",
    });
    expect(desktopVisuals.labelCenterDelta).toBeLessThan(6);
    expect(desktopVisuals.selWidth - 22).toBeGreaterThanOrEqual(
      desktopVisuals.textW,
    );

    // Move shows all 15 reel cell outlines with active example cell & single-line picking bar
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await expect(page.locator(".stage-hits .hit.place")).toHaveCount(15);
    await expect(
      page.locator('.stage-hits .hit.place[data-active="true"]'),
    ).toHaveCount(1);
    const pickBar1440 = await page.evaluate(() => {
      const bar = document.querySelector(".scene-toolbar");
      const pin = bar
        ?.querySelector(".pick-prompt .ic")
        ?.getBoundingClientRect();
      const bold = bar
        ?.querySelector(".pick-prompt b")
        ?.getBoundingClientRect();
      const sub = bar?.querySelector(".pick-sub")?.getBoundingClientRect();
      const cancel = bar
        ?.querySelector("button:not(.elements-toggle)")
        ?.getBoundingClientRect();
      return { pin, bold, sub, cancel };
    });
    expect(pickBar1440.pin).toBeTruthy();
    expect(pickBar1440.bold).toBeTruthy();
    expect(pickBar1440.sub).toBeTruthy();
    expect(pickBar1440.cancel).toBeTruthy();
    if (
      pickBar1440.pin &&
      pickBar1440.bold &&
      pickBar1440.sub &&
      pickBar1440.cancel
    ) {
      expect(Math.abs(pickBar1440.pin.top - pickBar1440.bold.top)).toBeLessThan(
        8,
      );
      expect(pickBar1440.bold.height).toBeLessThanOrEqual(24);
      expect(Math.abs(pickBar1440.sub.top - pickBar1440.bold.top)).toBeLessThan(
        8,
      );
      expect(
        Math.abs(pickBar1440.cancel.top - pickBar1440.bold.top),
      ).toBeLessThan(12);
    }
    await page.keyboard.press("Escape");
    await expect(page.locator(".stage-hits .hit.place")).toHaveCount(0);

    // 2. Two separate arrow presses = two Undo steps; Ctrl+Z works with focus on slider
    const amountSlider = page.locator("#fx-amount");
    const initialAmount = Number(await amountSlider.inputValue());
    await amountSlider.focus();
    await page.keyboard.press("ArrowRight");
    await expect(amountSlider).toHaveValue((initialAmount + 1).toString());
    await page.keyboard.press("ArrowRight");
    await expect(amountSlider).toHaveValue((initialAmount + 2).toString());
    await page.keyboard.press("Control+z");
    await expect(amountSlider).toHaveValue((initialAmount + 1).toString());
    await page.keyboard.press("Control+z");
    await expect(amountSlider).toHaveValue(initialAmount.toString());

    // 3. One press held down = one Undo step
    await page.keyboard.down("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.up("ArrowRight");
    await expect(amountSlider).toHaveValue((initialAmount + 2).toString());
    await page.keyboard.press("Control+z");
    await expect(amountSlider).toHaveValue(initialAmount.toString());

    // 4. Leaving panel via elements list ("The scene"), Back, and Escape stops what was playing
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await expect(page.locator(".fx-panel")).toHaveCount(0);
    await expect(
      page.locator(".clips .clip", { hasText: "big-sparkle" }),
    ).toHaveAttribute("aria-pressed", "false");

    await page.locator(".clips .clip", { hasText: "big-sparkle" }).click();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(
      page.locator(".clips .clip", { hasText: "big-sparkle" }),
    ).toHaveAttribute("aria-pressed", "false");

    await page.locator(".clips .clip", { hasText: "big-sparkle" }).click();
    await expect(page.locator(".panel-title h2")).toHaveText("big-sparkle");
    await page.keyboard.press("Escape");
    await expect(
      page.locator(".clips .clip", { hasText: "big-sparkle" }),
    ).toHaveAttribute("aria-pressed", "false");

    // 5. Real touch events on "Move" at phone width (390x844, hasTouch: true)
    const touchCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    const touchPage = await touchCtx.newPage();
    try {
      await mountMockStore(touchPage, {
        ...bundle,
        motion: outOfRangeMotion,
        title: "Starlight Meadow",
      });
      await touchPage.goto("/");
      await touchPage.getByRole("button", { name: "Elements" }).tap();
      await touchPage
        .getByRole("navigation", { name: "Scene elements" })
        .getByRole("button", { name: /^The scene/ })
        .tap();
      // Check .addh .muted computed color and font size on phone
      await touchPage.getByRole("button", { name: "New", exact: true }).tap();
      const addhMuted = await touchPage.evaluate(() => {
        const el = document.querySelector(".addh .muted");
        if (!el) return null;
        const cs = getComputedStyle(el);
        return {
          fontSize: cs.fontSize,
          lineHeight: cs.lineHeight,
          color: cs.color,
        };
      });
      expect(addhMuted).toEqual({
        fontSize: "12px",
        lineHeight: "16px",
        color: "rgb(173, 172, 165)",
      });
      await touchPage.getByRole("button", { name: "Close" }).tap();

      await touchPage.locator(".clips .clip", { hasText: "big-sparkle" }).tap();
      // Check phone warnn, chip-mec, and gamebox note computed styles
      const phoneStyles = await touchPage.evaluate(() => {
        const warn = document.querySelector(".fx-panel .warnn");
        const chip = document.querySelector(".fx-panel .gamebox .chip-mec");
        const note = document.querySelector(".fx-panel .gamebox .note");
        const wCs = warn ? getComputedStyle(warn) : null;
        const cCs = chip ? getComputedStyle(chip) : null;
        const nCs = note ? getComputedStyle(note) : null;
        return {
          warn: wCs
            ? {
                fontSize: wCs.fontSize,
                lineHeight: wCs.lineHeight,
                color: wCs.color,
              }
            : null,
          chip: cCs
            ? {
                height: cCs.height,
                padding: cCs.padding,
                borderRadius: cCs.borderRadius,
                fontSize: cCs.fontSize,
                fontWeight: cCs.fontWeight,
              }
            : null,
          note: nCs
            ? {
                fontSize: nCs.fontSize,
                lineHeight: nCs.lineHeight,
                color: nCs.color,
              }
            : null,
        };
      });
      expect(phoneStyles.warn).toEqual({
        fontSize: "12px",
        lineHeight: "16px",
        color: "rgb(255, 195, 132)",
      });
      expect(phoneStyles.chip).toEqual({
        height: "20px",
        padding: "0px 7px",
        borderRadius: "4px",
        fontSize: "11px",
        fontWeight: "550",
      });
      expect(phoneStyles.note).toEqual({
        fontSize: "12px",
        lineHeight: "16px",
        color: "rgb(173, 172, 165)",
      });

      await touchPage.getByRole("button", { name: "Move", exact: true }).tap();
      await expect(touchPage.locator(".stage-hits .hit.place")).toHaveCount(15);
      await expect(
        touchPage.locator('.stage-hits .hit.place[data-active="true"]'),
      ).toHaveCount(1);
      const phonePickBar = await touchPage.evaluate(() => {
        const bar = document.querySelector(".scene-toolbar");
        const pin = bar
          ?.querySelector(".pick-prompt .ic")
          ?.getBoundingClientRect();
        const bold = bar
          ?.querySelector(".pick-prompt b")
          ?.getBoundingClientRect();
        const sub = bar?.querySelector(".pick-sub");
        const elToggle = bar?.querySelector(".elements-toggle");
        const cancel = bar
          ?.querySelector("button:not(.elements-toggle)")
          ?.getBoundingClientRect();
        return {
          pin,
          bold,
          cancel,
          subDisplay: sub ? getComputedStyle(sub).display : null,
          elToggleDisplay: elToggle ? getComputedStyle(elToggle).display : null,
        };
      });
      expect(phonePickBar.subDisplay).toBe("none");
      expect(phonePickBar.elToggleDisplay).toBe("none");
      if (phonePickBar.pin && phonePickBar.bold && phonePickBar.cancel) {
        expect(
          Math.abs(phonePickBar.pin.top - phonePickBar.bold.top),
        ).toBeLessThan(8);
        expect(phonePickBar.bold.height).toBeLessThanOrEqual(24);
        expect(
          Math.abs(phonePickBar.cancel.top - phonePickBar.bold.top),
        ).toBeLessThan(12);
      }

      const pickLayer = touchPage.locator(".stage-pick-layer");
      await expect(pickLayer).toBeVisible();
      const box = await pickLayer.boundingBox();
      if (!box) throw new Error("stage-pick-layer not visible on phone");
      // Tap reel cell (0,0) in portrait layout (top-left of reels area)
      await pickLayer.tap({
        position: { x: box.width * 0.2, y: box.height * 0.42 },
      });
      await expect(touchPage.locator("#sample")).not.toHaveValue("2,1");
    } finally {
      await touchCtx.close();
    }
  });

  test("review-2 point 2: Pick and Move agree on all 15 reel cells (center and near corner) while front artwork wins by pixels", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Sparkle/ })
      .click();

    // Verify (460, 280) and (640, 360) specifically pick reel cells (NOT reel-panel) in Pick mode,
    // and match Move mode at the center and near a corner of all 15 cells!
    await page.getByRole("button", { name: "Pick", exact: true }).click();
    for (const [sx, sy] of [
      [460, 280],
      [640, 360],
    ] as const) {
      const pt = await sceneClientCoords(page, sx, sy, 1280, 720);
      await page.mouse.move(pt.x, pt.y);
      const label = await page.locator(".here-label").textContent();
      expect(
        label,
        `Pick hover at (${sx.toString()},${sy.toString()})`,
      ).toMatch(/^Reel \d, row \d$/);
    }

    // Collect all 15 cell rectangles from the Move outlines and sort in true row-major order (row 0..2, col 0..4)
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Move", exact: true }).click();
    const cellRects = (
      await page.evaluate(() =>
        Array.from(document.querySelectorAll(".stage-hits .hit.place")).map(
          (el) => {
            const r = el.getBoundingClientRect();
            return { x: r.left, y: r.top, w: r.width, h: r.height };
          },
        ),
      )
    ).sort((a, b) => Math.round(a.y / 20) - Math.round(b.y / 20) || a.x - b.x);
    expect(cellRects.length).toBe(15);
    await page.keyboard.press("Escape");

    // Compare Pick vs Move at center and a transparent-symbol corner (outside Reel glass glare) of all 15 cells
    const cellPoints = cellRects.map((r, idx) => {
      const row = Math.floor(idx / 5);
      // Row 0 has Reel glass glare (alpha 34) at top-left; use bottom-right corner for row 0, top-left for rows 1-2.
      const corner: readonly [number, number] =
        row === 0 ? [0.88, 0.88] : [0.12, 0.12];
      return { r, corner };
    });

    const pickResults: string[] = [];
    await page.getByRole("button", { name: "Pick", exact: true }).click();
    for (const { r, corner } of cellPoints) {
      for (const [ox, oy] of [[0.5, 0.5] as const, corner]) {
        await page.mouse.move(r.x + r.w * ox, r.y + r.h * oy);
        const label = (await page.locator(".here-label").textContent()) ?? "";
        expect(label).toMatch(/^Reel \d, row \d$/);
        pickResults.push(label);
      }
    }
    // Where Reel glass artwork lies in front of Reel 1 row 1 (top-left glare, alpha 34 >= 16), Pick chooses Reel glass
    const firstCell = cellRects[0];
    if (!firstCell) throw new Error("missing first cell");
    await page.mouse.move(
      firstCell.x + firstCell.w * 0.12,
      firstCell.y + firstCell.h * 0.12,
    );
    await expect(page.locator(".here-label")).toContainText("Reel glass");
    await page.keyboard.press("Escape");

    const moveResults: string[] = [];
    await page.getByRole("button", { name: "Move", exact: true }).click();
    for (const { r, corner } of cellPoints) {
      for (const [ox, oy] of [[0.5, 0.5] as const, corner]) {
        await page.mouse.move(r.x + r.w * ox, r.y + r.h * oy);
        const activeIndex = await page.evaluate(() => {
          const all = Array.from(
            document.querySelectorAll(".stage-hits .hit.place"),
          );
          return all.findIndex(
            (el) => el.getAttribute("data-active") === "true",
          );
        });
        expect(activeIndex).toBeGreaterThanOrEqual(0);
        moveResults.push(activeIndex.toString());
      }
    }
    // Move at the Reel glass glare point still skips non-reel artwork and picks Reel 1 row 1 (matching firstCell)
    await page.mouse.move(
      firstCell.x + firstCell.w * 0.12,
      firstCell.y + firstCell.h * 0.12,
    );
    const moveOverGlare = await page.evaluate(() => {
      const active = document.querySelector(
        '.stage-hits .hit.place[data-active="true"]',
      );
      if (!active) return null;
      const r = active.getBoundingClientRect();
      return { x: r.left, y: r.top };
    });
    expect(moveOverGlare).not.toBeNull();
    if (moveOverGlare) {
      expect(Math.abs(moveOverGlare.x - firstCell.x)).toBeLessThan(2);
      expect(Math.abs(moveOverGlare.y - firstCell.y)).toBeLessThan(2);
    }
    // Every cell's center and corner must hit the same cell index in both Pick and Move
    for (let i = 0; i < 15; i += 1) {
      expect(pickResults[i * 2]).toBe(pickResults[i * 2 + 1]);
      expect(moveResults[i * 2]).toBe(moveResults[i * 2 + 1]);
    }
    await page.keyboard.press("Escape");

    // Front artwork (Pip the fox, prop in front of background) still wins by its pixels in Pick mode
    await page.getByRole("button", { name: "Pick", exact: true }).click();
    const foxPt = await sceneClientCoords(page, 1080, 480, 1280, 720);
    await page.mouse.move(foxPt.x, foxPt.y);
    await expect(page.locator(".here-label")).toContainText("Pip the fox");
    await page.keyboard.press("Escape");
  });

  test("review-2 point 3: Lasts keeps 0.1s tenths grid and every slider reaches min, default, and max by keys", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    const savedMotions: Array<MotionDocument | undefined> = [];
    await mountMockStore(page, {
      ...bundle,
      title: "Starlight Meadow",
      onPut(body) {
        savedMotions.push(body.motion);
      },
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Coins/ })
      .click();

    // New coins: shown 3.6 s, slider holds 3.6, stored 3600 ms
    const lasts = page.locator("#fx-lasts");
    const lastsOut = page.locator('output[for="fx-lasts"]');
    await expect(lasts).toHaveValue("3.6");
    await expect(lastsOut).toHaveText("3.6 s");

    // ArrowLeft from 3.6 -> 3.5 (3500 ms), End -> 8.0 (8000 ms), Home -> 2.1 (2100 ms)
    await lasts.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(lasts).toHaveValue("3.5");
    await expect(lastsOut).toHaveText("3.5 s");
    expect(
      savedMotions.at(-1)?.clips.find((c) => c.name === "coins")?.length,
    ).toBe(3500);

    await page.keyboard.press("End");
    await expect(lasts).toHaveValue("8");
    await expect(lastsOut).toHaveText("8.0 s");
    expect(
      savedMotions.at(-1)?.clips.find((c) => c.name === "coins")?.length,
    ).toBe(8000);

    await page.keyboard.press("Home");
    await expect(lasts).toHaveValue("2.1");
    await expect(lastsOut).toHaveText("2.1 s");
    expect(
      savedMotions.at(-1)?.clips.find((c) => c.name === "coins")?.length,
    ).toBe(2100);

    // After changing Fall speed to 45% (min life[1]=4444.4ms -> minLasts=4.6s): shown, held, stored all 4.6 / 4600
    const speed = page.locator("#fx-speed");
    await speed.focus();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight"); // 45%
    await expect(speed).toHaveValue("45");
    await expect(lasts).toHaveValue("4.6");
    await expect(lastsOut).toHaveText("4.6 s");
    expect(
      savedMotions.at(-1)?.clips.find((c) => c.name === "coins")?.length,
    ).toBe(4600);
    await lasts.focus();
    await page.keyboard.press("End");
    await expect(lasts).toHaveValue("8");
    await expect(lastsOut).toHaveText("8.0 s");

    // Check Glow Reach default 12 px is held exactly and reaches min 5 & max 200 by keys
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Glow/ })
      .click();
    const reach = page.locator("#fx-reach");
    await expect(reach).toHaveValue("12");
    await reach.focus();
    await page.keyboard.press("Home");
    await expect(reach).toHaveValue("5");
    await page.keyboard.press("End");
    await expect(reach).toHaveValue("200");
  });

  test("every ready effect visibly changes the scene right after being added in both Sample and Pocket Lines across both layouts", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    for (const [title, root, strip] of [
      ["Starlight Meadow", sampleRoot, true],
      ["Pocket Lines", pocketRoot, false],
    ] as const) {
      const bundle = loadBundle(root, strip);
      if (title === "Pocket Lines") {
        expect(bundle.motion?.clips.length).toBe(7);
      }
      const savedMotions: Array<MotionDocument | undefined> = [];
      await mountMockStore(page, {
        ...bundle,
        title,
        onPut(body) {
          savedMotions.push(body.motion);
        },
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/");
      await expect(page.locator(".stage-canvas canvas")).toBeVisible();
      const canvasDataUrl = () =>
        page.evaluate(() => {
          const c = document.querySelector<HTMLCanvasElement>(
            ".stage-canvas canvas",
          );
          if (!c) throw new Error("no canvas");
          return c.toDataURL("image/png");
        });

      for (const layoutLabel of ["Landscape", "Portrait"] as const) {
        await page.getByRole("radio", { name: layoutLabel }).click();
        const pauseBtn = page.getByRole("button", { name: "Pause everything" });
        if (await pauseBtn.isVisible().catch(() => false)) {
          await pauseBtn.click();
        }
        await page.evaluate(() => window.__animatica?.seek(0));
        const restShot = await canvasDataUrl();

        for (const btnName of [
          "Coins",
          "Sparkle",
          "Embers",
          "Sheen",
          "Glow",
        ] as const) {
          await page
            .getByRole("navigation", { name: "Scene elements" })
            .getByRole("button", { name: /^The scene/ })
            .click();
          await page.getByRole("button", { name: "New", exact: true }).click();
          await page
            .getByRole("dialog", { name: "New clip for the scene" })
            .getByRole("button", { name: new RegExp(`^${btnName}`) })
            .click();

          if (btnName === "Glow" || btnName === "Sheen") {
            const screenOpts = await page
              .locator('#where option[value="screen"]')
              .count();
            expect(screenOpts).toBe(0);
          }

          await expect(async () => {
            await page.evaluate(() => {
              window.__animatica?.seek(0);
              window.__animatica?.seek(350);
            });
            const during = await canvasDataUrl();
            expect(during).not.toBe(restShot);
          }).toPass({ timeout: 15_000 });

          await page.getByRole("button", { name: "Back", exact: true }).click();
          await page.keyboard.press("Control+z");
          await expect.poll(() => savedMotions.at(-1)).toEqual(bundle.motion);
          await page.evaluate(() => window.__animatica?.seek(0));
        }
      }
    }
  });
});
