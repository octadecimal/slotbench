import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  motionChecksum,
  readMotion,
  type MotionDocument,
} from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { z } from "zod";

const sampleRoot = resolve(import.meta.dirname, "../sample");

const manifestSchema = z.object({
  images: z.record(
    z.string(),
    z.object({ levels: z.tuple([z.object({ file: z.string() })]) }),
  ),
});

interface SampleBundle {
  readonly scene: BuiltScene;
  readonly motion: MotionDocument;
  readonly motionChecksum: string;
  readonly pictureFiles: Record<string, { file: string; bytes: number }>;
  readonly pictureBytes: Map<string, Buffer>;
}

function loadSampleBundle(): SampleBundle {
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
  return { scene, motion, motionChecksum: sha, pictureFiles, pictureBytes };
}

async function mountMockStore(
  page: Page,
  payload: {
    readonly scene: BuiltScene;
    readonly motion?: MotionDocument | undefined;
    readonly motionChecksum?: string | undefined;
    readonly motionError?: string | undefined;
    readonly pictureFiles: Record<string, { file: string; bytes: number }>;
    readonly pictureBytes: Map<string, Buffer>;
    readonly title: string;
  },
) {
  await page.route("**/scene-store", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        scene: payload.scene,
        ...(payload.motion !== undefined ? { motion: payload.motion } : {}),
        ...(payload.motionChecksum !== undefined
          ? { motionChecksum: payload.motionChecksum }
          : {}),
        ...(payload.motionError !== undefined
          ? { motionError: payload.motionError }
          : {}),
        revision: "test-rev",
        pictureFiles: payload.pictureFiles,
        title: payload.title,
      }),
    });
  });

  await page.route("**/scene-store/pictures/*", async (route) => {
    const id = route.request().url().split("/").at(-1) ?? "";
    const bytes = payload.pictureBytes.get(id);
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

test("selects every kind of element both ways, compares list with document, highlights symbol copies, and clears with Escape and x", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");

  // Compare rail list order and labels directly with the scene document.
  const railNames = await page
    .locator(".rail-list button.rail-row .rail-name")
    .allTextContents();
  expect(railNames).toEqual([
    "The scene",
    "Meadow flowers",
    "Pip the fox",
    "Hanging lantern",
    "Stone signpost",
    "Reel frame",
    "Reel glass",
    "Golden crown",
    "Firefly jar",
    "Star crystal",
    "Night berry",
    "Oak acorn",
    "Reel panel",
    "Night meadow",
  ]);

  // While playback is actively running, verify both a list selection and a stage selection work live.
  await expect(
    page.getByRole("button", { name: "Pause everything" }),
  ).toBeEnabled();
  await page
    .locator(".rail-list button.rail-row", { hasText: "Pip the fox" })
    .first()
    .click();
  await expect(page.locator(".details .panel-head h2")).toHaveText(
    "Pip the fox",
  );
  await expect(
    page.locator('.hit.sel[data-target="element:guardian"]'),
  ).toHaveCount(1);
  await page.locator('.hit[data-target="element:lantern"] .tag').click();
  await expect(page.locator(".details .panel-head h2")).toHaveText(
    "Hanging lantern",
  );
  await expect(
    page.locator('.rail-list button.rail-row[aria-current="true"] .rail-name'),
  ).toHaveText("Hanging lantern");

  // Pause before the 25-click full-kind sweep so software WebGL doesn't starve the main thread.
  await page.getByRole("button", { name: "Pause everything" }).click();

  // Select every kind via the rail list, then verify details panel & scene highlight.
  const cases: readonly [string, string, string, boolean][] = [
    ["The scene", "scene", "Scene", false],
    ["Night meadow", "element:meadow-bg", "Background", true],
    ["Pip the fox", "element:guardian", "Prop", true],
    ["Reel frame", "element:reel-frame", "Frame", true],
    ["Meadow flowers", "element:foreground", "Foreground", true],
    ["Reel panel", "element:reel-panel", "Panel", true],
    ["Reel glass", "element:reel-overlay", "Overlay", true],
    ["Golden crown", "symbol:crown", "Symbol", true],
  ];

  for (const [name, key, kindText, hasStageHit] of cases) {
    await page
      .locator(".rail-list button.rail-row", { hasText: name })
      .first()
      .click();
    await expect(page.locator(".details .panel-head h2")).toHaveText(name);
    if (key === "scene") {
      await expect(page.locator(".stage-hits .here.all.plain")).toBeVisible();
    } else if (hasStageHit) {
      await expect(page.locator(`.hit.sel[data-target="${key}"]`)).toHaveCount(
        1,
      );
      await expect(page.locator(".details .panel-sub")).toContainText(kindText);
    }
    if (key === "symbol:crown") {
      // Crown appears 5 times on the reels: 1 primary .sel + 4 .same copies.
      await expect(
        page.locator('.hit.sel[data-target="symbol:crown"]'),
      ).toHaveCount(1);
      await expect(
        page.locator('.hit.same[data-target="symbol:crown"]'),
      ).toHaveCount(4);
    }
  }

  // Clear selection with x button.
  await page.getByRole("button", { name: "Clear selection" }).click();
  await expect(page.locator(".details .panel-head h2")).toHaveText(
    "Starlight Meadow",
  );

  // The scene itself is selected from the list only (the background covers the entire stage).
  // Every other kind (background, prop, frame, foreground, panel, overlay, symbol) is selected both ways.
  await page.locator('.hit[data-target="element:meadow-bg"] .pin').click();
  await expect(page.locator(".details .panel-head h2")).toHaveText(
    "Night meadow",
  );
  await page.getByRole("button", { name: "Clear selection" }).click();

  // Select every stage element kind directly on the stage (clicks on visible tag or still pin).
  for (const [name, key] of [
    ["Night meadow", "element:meadow-bg"],
    ["Pip the fox", "element:guardian"],
    ["Reel frame", "element:reel-frame"],
    ["Meadow flowers", "element:foreground"],
    ["Reel panel", "element:reel-panel"],
    ["Reel glass", "element:reel-overlay"],
    ["Golden crown", "symbol:crown"],
  ] as const) {
    const hit = page.locator(`.hit[data-target="${key}"]`).first();
    const tag = hit.locator(".tag");
    const pin = hit.locator(".pin");
    if ((await tag.count()) > 0) {
      await tag.click();
    } else if ((await pin.count()) > 0) {
      await pin.click();
    } else {
      await hit.click();
    }
    await expect(page.locator(".details .panel-head h2")).toHaveText(name);
    await expect(
      page.locator(
        `.rail-list button.rail-row[aria-current="true"] .rail-name`,
      ),
    ).toHaveText(name);
  }

  // Clear selection with Escape key.
  await page.keyboard.press("Escape");
  await expect(page.locator(".details .panel-head h2")).toHaveText(
    "Starlight Meadow",
  );

  // Filter All / Still matches unified moves count.
  await page.getByRole("radio", { name: "Still 8" }).click();
  await expect(page.locator(".rail-list button.rail-row")).toHaveCount(8);
  await page.getByRole("radio", { name: "All 13" }).click();
  await expect(page.locator(".rail-list button.rail-row")).toHaveCount(14);
});

test("idle clips animate across time, equal at same time, hold still when paused with zero draws, zero React renders, update() works without new canvas or jump, and 10 reopens leave 1 canvas", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await page.waitForTimeout(250);

  // 1. React does not re-render per frame during playback.
  const rendersBefore = await page.evaluate(() =>
    window.__animatica?.getRenderCount(),
  );
  const drawsBefore = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.drawCount ?? 0,
  );
  await page.waitForTimeout(600);
  const rendersAfter = await page.evaluate(() =>
    window.__animatica?.getRenderCount(),
  );
  const drawsAfter = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.drawCount ?? 0,
  );
  expect(drawsAfter).toBeGreaterThan(drawsBefore + 5);
  expect(rendersAfter).toBe(rendersBefore);

  // 2. Pause -> two pictures 1 second apart are equal and drawCount does not advance.
  await page.getByRole("button", { name: "Pause everything" }).click();
  await page.waitForTimeout(80);
  const pausedDraws1 = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.drawCount ?? 0,
  );
  const pausedClock1 = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.clockMs ?? 0,
  );
  const pausedShot1 = await page.locator(".stage-canvas canvas").screenshot();
  await page.waitForTimeout(1050);
  const pausedDraws2 = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.drawCount ?? 0,
  );
  const pausedShot2 = await page.locator(".stage-canvas canvas").screenshot();
  expect(pausedDraws2).toBe(pausedDraws1);
  expect(Buffer.compare(pausedShot1, pausedShot2)).toBe(0);

  // 3. Two different times differ; same time twice is identical.
  await page.evaluate(() => window.__animatica?.seek(200));
  const at200a = await page.locator(".stage-canvas canvas").screenshot();
  await page.evaluate(() => window.__animatica?.seek(1100));
  const at1100 = await page.locator(".stage-canvas canvas").screenshot();
  await page.evaluate(() => window.__animatica?.seek(200));
  const at200b = await page.locator(".stage-canvas canvas").screenshot();
  expect(Buffer.compare(at200a, at1100)).not.toBe(0);
  expect(Buffer.compare(at200a, at200b)).toBe(0);

  // 4. Document change reaches player via update() without a new canvas and without a clock jump.
  await page.evaluate(() => {
    const canvas = document.querySelector(".stage-canvas canvas");
    if (canvas) canvas.setAttribute("data-identity", "original-canvas");
  });
  await page.evaluate(() => window.__animatica?.seek(900));
  const beforeUpdate = await page.locator(".stage-canvas canvas").screenshot();
  const clockBeforeUpdate = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.clockMs ?? -1,
  );
  const changed = await page.evaluate(() =>
    window.__animatica?.runCommand({
      kind: "change-clip",
      clipId: "lantern-idle",
      clip: {
        kind: "movement",
        id: "lantern-idle",
        name: "idle",
        target: { kind: "element", id: "lantern" },
        length: 3400,
        strength: 2,
        hold: 0,
        easing: "even",
        loop: { start: 0, end: 3400 },
        bones: [
          {
            boneId: "hang",
            keys: [
              { at: 0, pose: [0, 0, -0.45, 1, 1] },
              { at: 0.5, pose: [0, 0, 0.45, 1, 1] },
              { at: 1, pose: [0, 0, -0.45, 1, 1] },
            ],
          },
        ],
      },
    }),
  );
  expect(changed).toBe(true);
  await page.waitForTimeout(80);
  const afterUpdate = await page.locator(".stage-canvas canvas").screenshot();
  const clockAfterUpdate = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.clockMs ?? -1,
  );
  await expect(
    page.locator('.stage-canvas canvas[data-identity="original-canvas"]'),
  ).toHaveCount(1);
  expect(clockAfterUpdate).toBe(clockBeforeUpdate);
  expect(Buffer.compare(beforeUpdate, afterUpdate)).not.toBe(0);

  // 5. Resuming from pause continues from pausedClock1 without jumping forward by the paused time.
  await page.evaluate((t) => window.__animatica?.seek(t), pausedClock1);
  await page.waitForTimeout(400);
  const resumeStartMs = await page.evaluate(() => performance.now());
  await page.getByRole("button", { name: "Play everything" }).click();
  await page.waitForTimeout(180);
  const resumed = await page.evaluate(
    (startMs) => ({
      clockMs: window.__animatica?.getLiveStats()?.clockMs ?? 0,
      elapsedMs: performance.now() - startMs,
    }),
    resumeStartMs,
  );
  expect(resumed.clockMs).toBeGreaterThan(pausedClock1);
  expect(resumed.clockMs - pausedClock1).toBeLessThanOrEqual(
    resumed.elapsedMs + 100,
  );

  // 6. Opening 10 times leaves strictly 1 canvas and 1 active live-picture instance (all prior ones destroyed).
  for (let i = 0; i < 10; i++) {
    await page.evaluate(() => window.__animatica?.reopen());
    await page.waitForSelector(".stage-canvas canvas");
  }
  await expect(page.locator("canvas")).toHaveCount(1);
  const liveCount = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.activeInstances ?? 0,
  );
  expect(liveCount).toBe(1);
});

test("still scene with no animation at all matches sketch", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  const stillScene: BuiltScene = { ...bundle.scene };
  delete stillScene.animation;
  await mountMockStore(page, {
    scene: stillScene,
    pictureFiles: bundle.pictureFiles,
    pictureBytes: bundle.pictureBytes,
    title: "Starlight Meadow",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");

  await expect(
    page.getByText("Nothing in this scene is animated yet."),
  ).toBeVisible();
  await expect(page.locator(".panel-count")).toHaveText("0 of 13");
  await expect(
    page.getByRole("button", { name: "Play everything" }),
  ).toBeDisabled();

  await page
    .locator(".rail-list button.rail-row", { hasText: "Pip the fox" })
    .click();
  await expect(page.getByText("Nothing here is animated yet.")).toBeVisible();
});

test("one broken clip beside working ones keeps working clips playing, shows warning and library message, and shortens phone tag", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  const brokenMotion = structuredClone(bundle.motion);
  // Remove guardian-idle and break guardian-cheer with 2 missing track bones.
  brokenMotion.clips = brokenMotion.clips.filter(
    (c) => c.id !== "guardian-idle",
  );
  const cheer = brokenMotion.clips.find((c) => c.id === "guardian-cheer");
  if (cheer?.kind === "movement") {
    cheer.bones.push(
      { boneId: "missing-arm", keys: [{ at: 0, pose: [0, 0, 0, 1, 1] }] },
      { boneId: "missing-ear", keys: [{ at: 0, pose: [0, 0, 0, 1, 1] }] },
    );
  }
  const nextSha = await motionChecksum(brokenMotion);
  const brokenScene: BuiltScene = {
    ...bundle.scene,
    animation: {
      ...(bundle.scene.animation ?? {
        motion: nextSha,
        pictures: [],
        fitted: [],
      }),
      motion: nextSha,
    },
  };

  await mountMockStore(page, {
    scene: brokenScene,
    motion: brokenMotion,
    motionChecksum: nextSha,
    pictureFiles: bundle.pictureFiles,
    pictureBytes: bundle.pictureBytes,
    title: "Starlight Meadow",
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");

  // Moving count drops from 5 to 4; Still rises from 8 to 9.
  await expect(page.locator(".panel-count")).toHaveText("4 of 13");
  await expect(page.getByRole("radio", { name: "Still 9" })).toBeVisible();

  // Working clips STILL animate!
  const frame1 = await page.locator(".stage-canvas canvas").screenshot();
  await page.waitForTimeout(400);
  const frame2 = await page.locator(".stage-canvas canvas").screenshot();
  expect(Buffer.compare(frame1, frame2)).not.toBe(0);

  // Rail row shows 1 clip + warning chip + dash mark.
  const foxRow = page.locator(".rail-list button.rail-row", {
    hasText: "Pip the fox",
  });
  await expect(foxRow).toContainText("1 clip");
  await expect(foxRow.locator(".rail-warn-chip")).toContainText("clip");
  await expect(foxRow.locator(".mark.off")).toHaveCount(1);

  // Scene panel shows broken clip card; clicking it selects Pip the fox and shows library sentence + count of extra problems.
  const warnCard = page.locator(".details .clip-warn", {
    hasText: "Pip the fox · cheer",
  });
  await expect(warnCard).toBeVisible();
  await warnCard.click();
  const warnBox = page.locator(".details .warnbox");
  await expect(warnBox).toContainText("cheer can’t be played.");
  await expect(warnBox).toContainText("The movement refers to a missing bone.");
  await expect(warnBox).toContainText("(1 more problem.)");
  await expect(warnBox).toContainText("Pip the fox stands still.");

  // On phone, the warning tag hides the longer "can't play" words so it doesn't cover the reels or reel pins.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("radio", { name: "Landscape" }).click();
  await page.waitForTimeout(80);
  const foxTag = page.locator('.hit[data-target="element:guardian"] .tag');
  await expect(foxTag.locator(".wn")).toBeVisible();
  await expect(foxTag.locator(".warn-text")).toBeHidden();
  await assertNoTagOverlapAndInBounds(page);
});

test("broken motion file shows scene at rest with one sentence in the scene panel", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  await mountMockStore(page, {
    scene: bundle.scene,
    motion: bundle.motion,
    motionChecksum: "f".repeat(64),
    pictureFiles: bundle.pictureFiles,
    pictureBytes: bundle.pictureBytes,
    title: "Starlight Meadow",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");

  await expect(page.locator(".details .warnbox")).toHaveText(
    "The animation file does not match the scene.",
  );
  await expect(page.locator(".panel-count")).toHaveText("0 of 13");
  await expect(
    page.getByRole("button", { name: "Play everything" }),
  ).toBeDisabled();
});

test("unreadable folder shows error screen and Try again recovers", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  let fail = true;
  await page.route("**/scene-store", async (route) => {
    if (fail) {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          why: "refused",
          message: "The scene file is not a valid built scene.",
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        scene: bundle.scene,
        motion: bundle.motion,
        motionChecksum: bundle.motionChecksum,
        revision: "recovered",
        pictureFiles: bundle.pictureFiles,
        title: "Starlight Meadow",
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
    await route.fulfill({ status: 200, contentType: "image/png", body: bytes });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Couldn’t read this scene" }),
  ).toBeVisible();
  fail = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByRole("heading", { name: "Starlight Meadow", level: 1 }),
  ).toBeVisible();
});

test("no server behind the page shows No scene is open", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "No scene is open" }),
  ).toBeVisible();
  await expect(
    page.getByText("Start Animatica with a game folder to open its scene."),
  ).toBeVisible();
});

test("prefers-reduced-motion starts paused until user clicks Play", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const bundle = loadSampleBundle();
  await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");

  await expect(
    page.getByRole("button", { name: "Play everything" }),
  ).toBeEnabled();
  const s1 = await page.locator(".stage-canvas canvas").screenshot();
  await page.waitForTimeout(400);
  const s2 = await page.locator(".stage-canvas canvas").screenshot();
  expect(Buffer.compare(s1, s2)).toBe(0);

  await page.getByRole("button", { name: "Play everything" }).click();
  await page.waitForTimeout(450);
  const s3 = await page.locator(".stage-canvas canvas").screenshot();
  expect(Buffer.compare(s1, s3)).not.toBe(0);
});

test("portrait layout switch keeps selection, clock, and pause state, handles element missing from portrait, and preserves aspect ratios for 16:9, 9:16, and nearly square scenes", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });

  // 1. Desktop starts in Landscape (16:9).
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(page.getByRole("radio", { name: "Landscape" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  const landBox = await page.locator(".stage-box").boundingBox();
  expect(landBox).not.toBeNull();
  expect((landBox?.width ?? 0) / (landBox?.height ?? 1)).toBeCloseTo(16 / 9, 2);

  // Select Stone signpost (hidden in portrait) and Pause.
  await page
    .locator(".rail-list button.rail-row", { hasText: "Stone signpost" })
    .click();
  await page.getByRole("button", { name: "Pause everything" }).click();
  await page.evaluate(() => window.__animatica?.seek(750));
  const clockBefore = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.clockMs,
  );

  // Switch to Portrait (9:16): selection, clock, and pause state stay; panel explains signpost isn't in portrait.
  await page.getByRole("radio", { name: "Portrait" }).click();
  await expect(page.locator(".details .panel-head h2")).toHaveText(
    "Stone signpost",
  );
  await expect(
    page.getByText("Stone signpost isn’t in the portrait layout."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Play everything" }),
  ).toBeVisible();
  const clockAfter = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.clockMs,
  );
  expect(clockAfter).toBe(clockBefore);
  const portBox = await page.locator(".stage-box").boundingBox();
  expect(portBox).not.toBeNull();
  expect((portBox?.width ?? 0) / (portBox?.height ?? 1)).toBeCloseTo(9 / 16, 2);

  // 2. Phone starts in Portrait and caps tall scene at <= 58% of screen height without stretching.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(page.getByRole("radio", { name: "Portrait" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  const phoneStage = await page.locator(".stage").boundingBox();
  const phoneBox = await page.locator(".stage-box").boundingBox();
  expect(phoneStage?.height ?? 999).toBeLessThanOrEqual(844 * 0.58 + 2);
  expect((phoneBox?.width ?? 0) / (phoneBox?.height ?? 1)).toBeCloseTo(
    9 / 16,
    2,
  );

  // 3. Nearly square scene (500x480) without portrait layout hides layout switch and never stretches.
  const squareScene = structuredClone(bundle.scene);
  delete squareScene.layouts.portrait;
  squareScene.layouts.landscape.size = { width: 500, height: 480 };
  squareScene.layouts.landscape.safeArea = {
    x: 0,
    y: 0,
    width: 500,
    height: 480,
  };
  squareScene.grid.opening = { x: 60, y: 60, width: 380, height: 300 };
  delete squareScene.grid.maskId;
  delete squareScene.animation;
  await page.unrouteAll();
  await mountMockStore(page, {
    scene: squareScene,
    pictureFiles: bundle.pictureFiles,
    pictureBytes: bundle.pictureBytes,
    title: "Square Meadow",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(page.getByRole("radiogroup", { name: "Layout" })).toHaveCount(0);
  const sqDesktop = await page.locator(".stage-box").boundingBox();
  expect((sqDesktop?.width ?? 0) / (sqDesktop?.height ?? 1)).toBeCloseTo(
    500 / 480,
    2,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  const sqPhone = await page.locator(".stage-box").boundingBox();
  expect((sqPhone?.width ?? 0) / (sqPhone?.height ?? 1)).toBeCloseTo(
    500 / 480,
    2,
  );
});

async function assertNoTagOverlapAndInBounds(page: Page) {
  const report = await page.evaluate(() => {
    const box = document.querySelector(".stage-box")?.getBoundingClientRect();
    if (!box) return { ok: false, reason: "no stage-box", count: 0 };
    const tags = Array.from(
      document.querySelectorAll<HTMLElement>(".stage-hits .hit .tag"),
    )
      .map((el) => ({
        target: el.closest(".hit")?.getAttribute("data-target") ?? "",
        text: el.textContent.trim(),
        rect: el.getBoundingClientRect(),
      }))
      .filter((entry) => entry.rect.width > 0 && entry.rect.height > 0);

    const outOfBounds: string[] = [];
    for (const t of tags) {
      if (
        t.rect.left < box.left - 1 ||
        t.rect.top < box.top - 1 ||
        t.rect.right > box.right + 1 ||
        t.rect.bottom > box.bottom + 1
      ) {
        outOfBounds.push(
          `${t.target} (${t.text}): tag=[${t.rect.left.toFixed(1)},${t.rect.top.toFixed(1)},${t.rect.right.toFixed(1)},${t.rect.bottom.toFixed(1)}] box=[${box.left.toFixed(1)},${box.top.toFixed(1)},${box.right.toFixed(1)},${box.bottom.toFixed(1)}]`,
        );
      }
    }

    const overlaps: string[] = [];
    for (let i = 0; i < tags.length; i++) {
      for (let j = i + 1; j < tags.length; j++) {
        const a = tags[i];
        const b = tags[j];
        if (!a || !b) continue;
        const hit =
          a.rect.left < b.rect.right - 0.5 &&
          a.rect.right > b.rect.left + 0.5 &&
          a.rect.top < b.rect.bottom - 0.5 &&
          a.rect.bottom > b.rect.top + 0.5;
        if (hit) {
          overlaps.push(`${a.target} <-> ${b.target}`);
        }
      }
    }

    const pins = Array.from(
      document.querySelectorAll<HTMLElement>(
        ".stage-hits .hit .pin:not(.pin-hidden)",
      ),
    )
      .map((el) => ({
        target: el.closest(".hit")?.getAttribute("data-target") ?? "",
        rect: el.getBoundingClientRect(),
      }))
      .filter((entry) => entry.rect.width > 0 && entry.rect.height > 0);

    for (const t of tags) {
      for (const p of pins) {
        const hitPin =
          t.rect.left < p.rect.right - 0.5 &&
          t.rect.right > p.rect.left + 0.5 &&
          t.rect.top < p.rect.bottom - 0.5 &&
          t.rect.bottom > p.rect.top + 0.5;
        if (hitPin) {
          overlaps.push(`${t.target} tag <-> ${p.target} pin`);
        }
      }
    }

    return {
      ok: outOfBounds.length === 0 && overlaps.length === 0,
      reason: [...outOfBounds, ...overlaps].join("; "),
      count: tags.length,
    };
  });
  expect(report.reason).toBe("");
  expect(report.ok).toBe(true);
}

test("fewer labels on stage: still elements show dash pin until hover/focus/select, tags never overlap or leave the scene at 1440 and 390 in both layouts and with a very long name", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });

  // Desktop 1440x900, Landscape & Portrait.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await page.getByRole("button", { name: "Pause everything" }).click();

  // Only moving non-symbol elements (Pip the fox, Hanging lantern) carry .tag initially.
  await expect(page.locator(".stage-hits .hit .tag")).toHaveCount(2);
  await expect(
    page.locator('.hit[data-target="element:guardian"] .tag'),
  ).toContainText("Pip the fox · 2");
  await expect(
    page.locator('.hit[data-target="element:lantern"] .tag'),
  ).toContainText("Hanging lantern · 1");
  // Still element has dash pin and full aria-label.
  const signpostHit = page.locator('.hit[data-target="element:signpost"]');
  await expect(signpostHit.locator(".pin.off")).toHaveCount(1);
  await expect(signpostHit.locator(".tag")).toHaveCount(0);
  await expect(signpostHit).toHaveAttribute(
    "aria-label",
    "Stone signpost, prop, still",
  );

  // Moving prop tags do not cover their own figure's face (upper 70% of prop box).
  const faceOverlap = await page.evaluate(() => {
    const failures: string[] = [];
    for (const id of ["element:guardian", "element:lantern"]) {
      const hit = document.querySelector(`.hit[data-target="${id}"]`);
      const tag = hit?.querySelector(".tag");
      if (!hit || !tag) {
        failures.push(`missing ${id}`);
        continue;
      }
      const hr = hit.getBoundingClientRect();
      const tr = tag.getBoundingClientRect();
      const faceBottom = hr.top + hr.height * 0.7;
      const overlapsFace =
        tr.left < hr.right &&
        tr.right > hr.left &&
        tr.top < faceBottom &&
        tr.bottom > hr.top;
      if (overlapsFace) failures.push(`${id} tag covers face`);
    }
    return failures;
  });
  expect(faceOverlap).toEqual([]);
  await assertNoTagOverlapAndInBounds(page);

  // Hovering a still element reveals its name tag without overlap.
  await signpostHit.hover();
  await expect(signpostHit.locator(".tag")).toContainText(
    "Stone signpost · still",
  );
  await assertNoTagOverlapAndInBounds(page);
  await page.mouse.move(10, 10);

  // Keyboard focus reveals a still element's name tag.
  await signpostHit.focus();
  await expect(signpostHit.locator(".tag")).toContainText(
    "Stone signpost · still",
  );
  await assertNoTagOverlapAndInBounds(page);

  // Portrait at 1440x900.
  await page.getByRole("radio", { name: "Portrait" }).click();
  await page.waitForTimeout(80);
  await assertNoTagOverlapAndInBounds(page);

  // Phone 390x844, Portrait & Landscape: tap selects still element and shows its name.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(80);
  await assertNoTagOverlapAndInBounds(page);
  await page.locator('.hit[data-target="element:foreground"] .pin.off').click();
  await expect(
    page.locator('.hit[data-target="element:foreground"] .tag'),
  ).toContainText("Meadow flowers · still");
  await assertNoTagOverlapAndInBounds(page);

  await page.getByRole("radio", { name: "Landscape" }).click();
  await page.waitForTimeout(80);
  await assertNoTagOverlapAndInBounds(page);

  // Very long name on a small element never leaves the scene and never overlaps another tag.
  const longScene = structuredClone(bundle.scene);
  const lanternEl = longScene.hierarchy.elements.find(
    (e) => e.id === "lantern",
  );
  if (lanternEl) {
    lanternEl.name =
      "Extremely Long Ornamental Hanging Brass Meadow Lantern With Seven Enchanted Glass Panes";
  }
  const foxEl = longScene.hierarchy.elements.find((e) => e.id === "guardian");
  if (foxEl) {
    foxEl.name =
      "Pip the Exceptionally Adventurous Starlight Meadow Fox Guardian";
  }
  await page.unrouteAll();
  await mountMockStore(page, {
    ...bundle,
    scene: longScene,
    title: "Starlight Meadow",
  });
  for (const vp of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(vp);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await assertNoTagOverlapAndInBounds(page);
    await page
      .getByRole("radio", {
        name: vp.width <= 760 ? "Landscape" : "Portrait",
      })
      .click();
    await page.waitForTimeout(80);
    await assertNoTagOverlapAndInBounds(page);
  }
});

test("Pocket Lines disambiguates duplicate names consistently across list, stage, panel, crumb, and aria-label at 1440 and 390", async ({
  page,
}) => {
  const pocketRoot = resolve(
    import.meta.dirname,
    "../../../libs/mechanaria/games/pocket-lines",
  );
  const scene = BuiltScene.parse(
    JSON.parse(readFileSync(resolve(pocketRoot, "scene/scene.json"), "utf8")),
  );
  const motionSha = scene.animation?.motion;
  expect(motionSha).toBeTruthy();
  const motion = motionSha
    ? readMotion(
        JSON.parse(
          readFileSync(
            resolve(pocketRoot, `scene/motion-${motionSha.slice(0, 8)}.json`),
            "utf8",
          ),
        ),
      )
    : undefined;
  const manifest = manifestSchema.parse(
    JSON.parse(
      readFileSync(resolve(pocketRoot, "assets/manifest.json"), "utf8"),
    ),
  );
  const pictureFiles: Record<string, { file: string; bytes: number }> = {};
  const pictureBytes = new Map<string, Buffer>();
  for (const [id, entry] of Object.entries(manifest.images)) {
    const buf = readFileSync(
      resolve(pocketRoot, "assets", entry.levels[0].file),
    );
    pictureBytes.set(id, buf);
    pictureFiles[id] = { file: entry.levels[0].file, bytes: buf.byteLength };
  }

  await mountMockStore(page, {
    scene,
    motion,
    motionChecksum: motionSha,
    pictureFiles,
    pictureBytes,
    title: "Pocket Lines",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");

  // Pocket Lines has Spin button, face (1 non-idle clip), Cherry (2), Lemon (2), and The scene (2), no idle clip.
  await expect(
    page.getByRole("button", { name: "Play everything" }),
  ).toBeDisabled();
  await expect(page.locator(".details .panel-count")).toHaveText("3 of 14");
  await expect(page.getByRole("radio", { name: "All 14" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Still 11" })).toBeVisible();
  await expect(page.locator(".details .warnbox")).toHaveCount(0);
  await expect(page.locator(".stage-hits .hit .tag")).toHaveCount(1);
  await expect(
    page.locator('.hit[data-target="element:spin-face"] .tag'),
  ).toContainText("Spin button, face · 1");
  await assertNoTagOverlapAndInBounds(page);

  // List displays parent-prefixed names for duplicates and leaves unique names unchanged.
  const railNames = await page
    .locator(".rail-list button.rail-row .rail-name")
    .allTextContents();
  expect(railNames).toContain("Spin button, face");
  expect(railNames).toContain("Bet minus, face");
  expect(railNames).toContain("Bet plus, face");
  expect(railNames).toContain("Balance readout, value");
  expect(railNames).toContain("Win readout, label");
  expect(railNames).toContain("reel frame");
  expect(railNames).toContain("table");

  // Clicking Spin button, face updates panel, crumb, stage tag, and aria-label with the exact same name.
  await page
    .locator(".rail-list button.rail-row", { hasText: "Spin button, face" })
    .click();
  await expect(page.locator(".details .panel-head h2")).toHaveText(
    "Spin button, face",
  );
  await expect(page.locator(".selection-crumb")).toHaveText(
    "Spin button, face",
  );
  const spinHit = page.locator('.hit[data-target="element:spin-face"]');
  await expect(spinHit).toHaveAttribute(
    "aria-label",
    "Spin button, face, prop, 1 clip",
  );
  await expect(spinHit.locator(".tag")).toContainText("Spin button, face · 1");
  await assertNoTagOverlapAndInBounds(page);

  // Clicking a still duplicate (Bet minus, face) reveals its still tag and matches aria-label.
  await page
    .locator(".rail-list button.rail-row", { hasText: "Bet minus, face" })
    .click();
  const betMinusHit = page.locator(
    '.hit[data-target="element:bet-minus-face"]',
  );
  await expect(betMinusHit).toHaveAttribute(
    "aria-label",
    "Bet minus, face, prop, still",
  );
  await expect(betMinusHit.locator(".tag")).toContainText(
    "Bet minus, face · still",
  );
  await assertNoTagOverlapAndInBounds(page);

  // Portrait layout at 1440 keeps counts, disabled Play, and non-overlapping tags.
  await page.getByRole("radio", { name: "Portrait" }).click();
  await expect(
    page.getByRole("button", { name: "Play everything" }),
  ).toBeDisabled();
  await assertNoTagOverlapAndInBounds(page);

  // Also check at 390x844 phone width.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(80);
  await expect(spinHit.locator(".tag")).toContainText("Spin button, face · 1");
  await expect(betMinusHit.locator(".tag")).toContainText(
    "Bet minus, face · still",
  );
  await assertNoTagOverlapAndInBounds(page);
});

test("sequence clip as the sole idle clip plays its children and moves across three times", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  const seqMotion = structuredClone(bundle.motion);
  for (const clip of seqMotion.clips) {
    if (clip.id === "big-win") {
      clip.name = "idle";
    } else if (clip.name.trim() === "idle") {
      clip.name = `paused-${clip.id}`;
    }
  }
  const nextSha = await motionChecksum(seqMotion);
  const seqScene: BuiltScene = {
    ...bundle.scene,
    animation: {
      ...(bundle.scene.animation ?? {
        motion: nextSha,
        pictures: [],
        fitted: [],
      }),
      motion: nextSha,
    },
  };

  await mountMockStore(page, {
    ...bundle,
    scene: seqScene,
    motion: seqMotion,
    motionChecksum: nextSha,
    title: "Starlight Meadow",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(
    page.getByRole("button", { name: "Pause everything" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Pause everything" }).click();

  await page.evaluate(() => window.__animatica?.seek(100));
  const at100 = await page.locator(".stage-canvas canvas").screenshot();
  await page.evaluate(() => window.__animatica?.seek(650));
  const at650 = await page.locator(".stage-canvas canvas").screenshot();
  await page.evaluate(() => window.__animatica?.seek(1450));
  const at1450 = await page.locator(".stage-canvas canvas").screenshot();

  expect(Buffer.compare(at100, at650)).not.toBe(0);
  expect(Buffer.compare(at650, at1450)).not.toBe(0);
  expect(Buffer.compare(at100, at1450)).not.toBe(0);
});

test("corrupt or wrong-size reel mask and bad picture isolate failure, report in scene panel, and keep rest playing", async ({
  page,
}) => {
  const bundle = loadSampleBundle();

  // 1. Corrupt reel-mask bytes
  const corruptBytes = new Map(bundle.pictureBytes);
  corruptBytes.set("reel-mask", Buffer.from("corrupt-png-bytes", "utf8"));
  await mountMockStore(page, {
    ...bundle,
    pictureBytes: corruptBytes,
    title: "Starlight Meadow",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(page.locator(".details .warnbox")).toContainText(
    "Reel mask can’t be read. The rest of the scene plays.",
  );
  const f1 = await page.locator(".stage-canvas canvas").screenshot();
  await page.waitForTimeout(350);
  const f2 = await page.locator(".stage-canvas canvas").screenshot();
  expect(Buffer.compare(f1, f2)).not.toBe(0);

  // 2. Wrong-size valid PNG for reel-mask + corrupt signpost (tests both wrong-size and "more" count)
  const wrongSizeBytes = new Map(bundle.pictureBytes);
  const tinyValidPng = bundle.pictureBytes.get("sym-crown-1");
  expect(tinyValidPng).toBeDefined();
  if (!tinyValidPng) return;
  wrongSizeBytes.set("reel-mask", tinyValidPng);
  wrongSizeBytes.set("signpost-1", tinyValidPng);
  await page.unrouteAll();
  await mountMockStore(page, {
    ...bundle,
    pictureBytes: wrongSizeBytes,
    title: "Starlight Meadow",
  });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(page.locator(".details .warnbox")).toContainText(
    "can’t be read.",
  );
  await expect(page.locator(".details .warnbox")).toContainText("1 more");
  await expect(page.locator(".details .warnbox")).toContainText(
    "The rest of the scene plays.",
  );
});

test("unavailable WebGL shows draw error card on stage and disables Play; context loss stops and recovers", async ({
  page,
}) => {
  const bundle = loadSampleBundle();

  // 1. No WebGL at startup -> error card on stage, Play disabled.
  await page.addInitScript({
    content: `
      (() => {
        const orig = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (type, ...args) {
          if (type === "webgl" || type === "webgl2" || type === "experimental-webgl") {
            return null;
          }
          return orig.call(this, type, ...args);
        };
      })();
    `,
  });
  await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(
    page.getByRole("heading", {
      name: "The scene can’t be drawn in this browser.",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Play everything" }),
  ).toBeDisabled();
});

test("WebGL context loss pauses playback with stage warning and resumes on restore", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(
    page.getByRole("button", { name: "Pause everything" }),
  ).toBeEnabled();

  const ext = await page.evaluateHandle(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      ".stage-canvas canvas",
    );
    const gl = canvas?.getContext("webgl2") ?? canvas?.getContext("webgl");
    const lose = gl?.getExtension("WEBGL_lose_context");
    if (!lose) throw new Error("WEBGL_lose_context unavailable");
    return lose;
  });

  await ext.evaluate((lose) => {
    lose.loseContext();
  });

  await expect(
    page.getByRole("heading", {
      name: "The scene can’t be drawn in this browser.",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Play everything" }),
  ).toBeDisabled();

  const drawsLost1 = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.drawCount ?? 0,
  );
  await page.waitForTimeout(300);
  const drawsLost2 = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.drawCount ?? 0,
  );
  expect(drawsLost2).toBe(drawsLost1);

  await ext.evaluate((lose) => {
    lose.restoreContext();
  });

  await expect(
    page.getByRole("heading", {
      name: "The scene can’t be drawn in this browser.",
    }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Pause everything" }),
  ).toBeEnabled();
});

test("missing symbol picture never shifts other reel cells into the wrong column/row", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  await page.setViewportSize({ width: 1440, height: 900 });

  // Capture baseline at 420 ms with all symbol pictures present.
  await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await page.getByRole("button", { name: "Pause everything" }).click();
  await page.evaluate(() => window.__animatica?.seek(420));
  const crownBox = await page
    .locator('.hit[data-target="symbol:crown"]')
    .first()
    .boundingBox();
  const jarBox = await page
    .locator('.hit[data-target="symbol:jar"]')
    .first()
    .boundingBox();
  expect(crownBox).not.toBeNull();
  expect(jarBox).not.toBeNull();
  if (!crownBox || !jarBox) return;
  const baseCrown = await page.screenshot({ clip: crownBox });
  const baseJar = await page.screenshot({ clip: jarBox });

  // Now remove sym-acorn-1 and verify crown and jar stay in their exact cells at 420 ms.
  const withoutAcorn = new Map(bundle.pictureBytes);
  withoutAcorn.delete("sym-acorn-1");
  await page.unrouteAll();
  await mountMockStore(page, {
    ...bundle,
    pictureBytes: withoutAcorn,
    title: "Starlight Meadow",
  });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await page.getByRole("button", { name: "Pause everything" }).click();
  await page.evaluate(() => window.__animatica?.seek(420));
  const afterCrown = await page.screenshot({ clip: crownBox });
  const afterJar = await page.screenshot({ clip: jarBox });
  expect(Buffer.compare(baseCrown, afterCrown)).toBe(0);
  expect(Buffer.compare(baseJar, afterJar)).toBe(0);
});

test("mixed grid with built-in sun alongside stored symbols lists Sun and renders its hit button", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  const mixedScene = structuredClone(bundle.scene);
  mixedScene.grid.symbols[0] = "sun";
  await mountMockStore(page, {
    ...bundle,
    scene: mixedScene,
    title: "Starlight Meadow",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(
    page.locator(".rail-list button.rail-row .rail-name", { hasText: "Sun" }),
  ).toHaveCount(1);
  await expect(page.locator('.hit[data-target="symbol:sun"]')).toHaveCount(1);
});

test("time T determinism after update(): shorter length, longer length, renamed clip, and clip stopping idle match seek(T)", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  const soleCoinMotion = structuredClone(bundle.motion);
  for (const clip of soleCoinMotion.clips) {
    if (clip.id === "coin-spin") {
      clip.name = "idle";
    } else if (clip.name.trim() === "idle") {
      clip.name = `non-idle-${clip.id}`;
    }
  }
  const sha = await motionChecksum(soleCoinMotion);
  const scene: BuiltScene = {
    ...bundle.scene,
    animation: {
      ...(bundle.scene.animation ?? { motion: sha, pictures: [], fitted: [] }),
      motion: sha,
    },
  };
  await mountMockStore(page, {
    ...bundle,
    scene,
    motion: soleCoinMotion,
    motionChecksum: sha,
    title: "Starlight Meadow",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await page.getByRole("button", { name: "Pause everything" }).click();
  await page.evaluate(() => window.__animatica?.seek(300));

  const coinTemplate = soleCoinMotion.clips.find((c) => c.id === "coin-spin");
  expect(coinTemplate?.kind).toBe("frames");
  if (!coinTemplate || coinTemplate.kind !== "frames") return;

  // 1. Shorter length: 800 -> 200 ms at T = 300 ms
  await page.evaluate((clip) => {
    window.__animatica?.runCommand({
      kind: "change-clip",
      clipId: "coin-spin",
      clip: { ...clip, length: 200 },
    });
  }, coinTemplate);
  await page.waitForTimeout(80);
  const afterShortUpdate = await page
    .locator(".stage-canvas canvas")
    .screenshot();
  await page.evaluate(() => window.__animatica?.seek(300));
  const afterShortSeek = await page
    .locator(".stage-canvas canvas")
    .screenshot();
  expect(Buffer.compare(afterShortUpdate, afterShortSeek)).toBe(0);

  // 2. Longer length: 200 -> 1400 ms at T = 300 ms
  await page.evaluate((clip) => {
    window.__animatica?.runCommand({
      kind: "change-clip",
      clipId: "coin-spin",
      clip: { ...clip, length: 1400 },
    });
  }, coinTemplate);
  await page.waitForTimeout(80);
  const afterLongUpdate = await page
    .locator(".stage-canvas canvas")
    .screenshot();
  await page.evaluate(() => window.__animatica?.seek(300));
  const afterLongSeek = await page.locator(".stage-canvas canvas").screenshot();
  expect(Buffer.compare(afterLongUpdate, afterLongSeek)).toBe(0);

  // 3. Renamed clip stops being idle -> returns immediately to rest matching seek(300)
  await page.evaluate((clip) => {
    window.__animatica?.runCommand({
      kind: "change-clip",
      clipId: "coin-spin",
      clip: { ...clip, name: "spin-once" },
    });
  }, coinTemplate);
  await page.waitForTimeout(80);
  const afterStopIdleUpdate = await page
    .locator(".stage-canvas canvas")
    .screenshot();
  await page.evaluate(() => window.__animatica?.seek(300));
  const afterStopIdleSeek = await page
    .locator(".stage-canvas canvas")
    .screenshot();
  expect(Buffer.compare(afterStopIdleUpdate, afterStopIdleSeek)).toBe(0);
  expect(Buffer.compare(afterShortUpdate, afterStopIdleUpdate)).not.toBe(0);
});

test("DPR changes at fixed CSS size resize backing buffer (with matchMedia renewal) and paused layout switch draws once", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  await page.addInitScript({
    content: `
      (() => {
        const origMatchMedia = window.matchMedia.bind(window);
        const dppxQueries = [];
        let fakeDpr = 1;
        Object.defineProperty(window, "devicePixelRatio", {
          configurable: true,
          get: () => fakeDpr,
        });
        window.matchMedia = (query) => {
          const m = /^\\(resolution:\\s*([0-9.]+)dppx\\)$/.exec(query);
          if (!m) return origMatchMedia(query);
          const target = Number(m[1]);
          const listeners = new Set();
          const entry = {
            query,
            target,
            listeners,
            mql: {
              media: query,
              get matches() { return fakeDpr === target; },
              onchange: null,
              addEventListener(type, fn, opts) {
                if (type === "change") listeners.add({ fn, once: Boolean(opts && opts.once) });
              },
              removeEventListener(type, fn) {
                for (const item of listeners) {
                  if (item.fn === fn) listeners.delete(item);
                }
              },
              addListener(fn) { listeners.add({ fn, once: false }); },
              removeListener(fn) {
                for (const item of listeners) {
                  if (item.fn === fn) listeners.delete(item);
                }
              },
              dispatchEvent() { return true; },
            },
          };
          dppxQueries.push(entry);
          return entry.mql;
        };
        window.addEventListener("test-set-dpr", (ev) => {
          const next = ev.detail;
          fakeDpr = next;
          for (const entry of [...dppxQueries]) {
            if (entry.target !== next && entry.listeners.size > 0) {
              for (const item of [...entry.listeners]) {
                if (item.once) entry.listeners.delete(item);
                item.fn({ matches: false, media: entry.query });
              }
            }
          }
        });
      })();
    `,
  });
  await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await page.getByRole("button", { name: "Pause everything" }).click();
  await page.waitForTimeout(80);

  // 1. Paused layout switch draws strictly once (coalesced layout + resize + update).
  const drawsBeforeSwitch = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.drawCount ?? 0,
  );
  await page.getByRole("radio", { name: "Portrait" }).click();
  await page.waitForTimeout(120);
  const drawsAfterSwitch = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.drawCount ?? 0,
  );
  expect(drawsAfterSwitch - drawsBeforeSwitch).toBe(1);

  // 2. Changing DPR 1 -> 2 -> 1.5 at the exact same CSS width updates backing pixels and renews matchMedia each time, drawing once per change.
  const readBacking = () =>
    page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>(
        ".stage-canvas canvas",
      );
      return {
        cssW: Math.round(c?.getBoundingClientRect().width ?? 0),
        backingW: c?.width ?? 0,
        dpr: window.devicePixelRatio,
        draws: window.__animatica?.getLiveStats()?.drawCount ?? 0,
      };
    });

  const at1 = await readBacking();
  expect(at1.dpr).toBe(1);
  expect(at1.backingW).toBe(at1.cssW);

  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("test-set-dpr", { detail: 2 }));
  });
  await page.waitForTimeout(80);
  const at2 = await readBacking();
  expect(at2.cssW).toBe(at1.cssW);
  expect(at2.backingW).toBe(at1.cssW * 2);
  expect(at2.draws - at1.draws).toBe(1);

  // Renewed listener catches the second change (2 -> 1.5) too!
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("test-set-dpr", { detail: 1.5 }));
  });
  await page.waitForTimeout(80);
  const at15 = await readBacking();
  expect(at15.cssW).toBe(at1.cssW);
  expect(at15.backingW).toBe(Math.round(at1.cssW * 1.5));
  expect(at15.draws - at2.draws).toBe(1);
});

test("parse-error store response shows specific error and orphan-target clip appears in scene panel warnings", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  // 1. Parse-error store response -> specific store message, NOT "The animation file is missing."
  await mountMockStore(page, {
    scene: bundle.scene,
    motionError: "Motion JSON has a syntax error on line 7.",
    pictureFiles: bundle.pictureFiles,
    pictureBytes: bundle.pictureBytes,
    title: "Starlight Meadow",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(page.locator(".details .warnbox")).toHaveText(
    "Motion JSON has a syntax error on line 7.",
  );

  // 2. Clip targeting missing element "gone" appears in the scene panel warnings.
  const orphanMotion = structuredClone(bundle.motion);
  const lantern = orphanMotion.clips.find((c) => c.id === "lantern-idle");
  if (lantern?.kind === "movement") {
    lantern.target = { kind: "element", id: "gone" };
  }
  const nextSha = await motionChecksum(orphanMotion);
  const orphanScene: BuiltScene = {
    ...bundle.scene,
    animation: {
      ...(bundle.scene.animation ?? {
        motion: nextSha,
        pictures: [],
        fitted: [],
      }),
      motion: nextSha,
    },
  };
  await page.unrouteAll();
  await mountMockStore(page, {
    ...bundle,
    scene: orphanScene,
    motion: orphanMotion,
    motionChecksum: nextSha,
    title: "Starlight Meadow",
  });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(page.locator(".details")).toContainText("idle");
  await expect(page.locator(".details")).toContainText("gone");
});

test("symbol idle clips animate inside their reel cells and DPR=2 canvas renders at 2x backing pixels", async ({
  browser,
}) => {
  const bundle = loadSampleBundle();
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const page = await ctx.newPage();
  await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");

  // 1. Backing buffer follows deviceScaleFactor=2 (fails if density is forced to 1).
  const backing = await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>(".stage-canvas canvas");
    return {
      dpr: window.devicePixelRatio,
      cssW: Math.round(c?.getBoundingClientRect().width ?? 0),
      cssH: Math.round(c?.getBoundingClientRect().height ?? 0),
      backingW: c?.width ?? 0,
      backingH: c?.height ?? 0,
    };
  });
  expect(backing.dpr).toBe(2);
  expect(backing.backingW).toBe(backing.cssW * 2);
  expect(backing.backingH).toBe(backing.cssH * 2);

  // 2. Symbol idle clips (crown, jar, crystal) actually move inside their cells across time.
  await page.getByRole("button", { name: "Pause everything" }).click();
  await page.getByRole("button", { name: "What moves" }).click();
  await page.waitForTimeout(80);
  for (const symKey of ["symbol:crown", "symbol:jar", "symbol:crystal"]) {
    const box = await page
      .locator(`.hit[data-target="${symKey}"]`)
      .first()
      .boundingBox();
    expect(box).not.toBeNull();
    if (!box) continue;
    await page.evaluate(() => window.__animatica?.seek(100));
    const s1 = await page.screenshot({ clip: box });
    await page.evaluate(() => window.__animatica?.seek(1150));
    const s2 = await page.screenshot({ clip: box });
    expect(Buffer.compare(s1, s2)).not.toBe(0);
  }
  await ctx.close();
});

test("at 390px with a selection nothing in the toolbar is cut off, and crumb and clear stay out of the phone bar", async ({
  page,
}) => {
  const assertBarFits = async () => {
    const metrics = await page.evaluate(() => {
      const bar = document.querySelector(".scene-toolbar");
      if (!bar) return null;
      const barRect = bar.getBoundingClientRect();
      const overflowing: string[] = [];
      for (const child of bar.children) {
        if (!(child instanceof HTMLElement)) continue;
        const style = getComputedStyle(child);
        if (style.display === "none" || style.visibility === "hidden") continue;
        const r = child.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.left < barRect.left - 0.5 || r.right > barRect.right + 0.5) {
          overflowing.push(
            `${child.className || child.tagName} (${r.left.toFixed(1)}..${r.right.toFixed(1)} vs ${barRect.left.toFixed(1)}..${barRect.right.toFixed(1)})`,
          );
        }
      }
      return {
        scrollWidth: bar.scrollWidth,
        clientWidth: bar.clientWidth,
        overflowing,
      };
    });
    expect(metrics).not.toBeNull();
    if (!metrics) return;
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
    expect(metrics.overflowing).toEqual([]);
  };

  // 1. With portrait layout switch: selection crumb and clear button are hidden on phone,
  // nothing in the bar is cut off, and the panel back arrow clears selection.
  await page.setViewportSize({ width: 390, height: 844 });
  await mountMockStore(page, {
    ...loadSampleBundle(),
    title: "Starlight Meadow",
  });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await page.getByRole("radio", { name: "Landscape" }).click();
  await page.locator('.hit[data-target="element:guardian"] .tag').click();
  await expect(page.locator(".details .panel-head h2")).toHaveText(
    "Pip the fox",
  );
  await expect(page.locator(".scene-toolbar .layout-switch")).toBeVisible();
  await expect(page.locator(".scene-toolbar .selection-crumb")).toBeHidden();
  await expect(page.locator(".scene-toolbar .selection-clear")).toBeHidden();
  await assertBarFits();

  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.locator(".details .panel-head h2")).toHaveText(
    "Starlight Meadow",
  );

  // 2. Without portrait layout switch: selection crumb and clear button also stay out of the phone bar
  // (per k-nolay-390.png; the panel below shows the name and its Back arrow clears selection).
  const noPortrait = loadSampleBundle();
  delete noPortrait.scene.layouts.portrait;
  await page.unroute("**/scene-store");
  await page.unroute("**/scene-store/pictures/*");
  await mountMockStore(page, { ...noPortrait, title: "Starlight Meadow" });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await page.locator('.hit[data-target="element:guardian"] .tag').click();
  await expect(page.locator(".scene-toolbar .layout-switch")).toHaveCount(0);
  await expect(page.locator(".scene-toolbar .selection-crumb")).toBeHidden();
  await expect(page.locator(".scene-toolbar .selection-clear")).toBeHidden();
  await assertBarFits();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.locator(".details .panel-head h2")).toHaveText(
    "Starlight Meadow",
  );
});

test("layout with no visible moving elements rests with Play disabled and zero draws, preserves play/pause choice across switches, and keeps sequence with one visible block playing", async ({
  page,
}) => {
  const bundle = loadSampleBundle();

  // 1. Only lantern-idle is idle, and lantern is hidden in Portrait.
  const lanternOnlyMotion = structuredClone(bundle.motion);
  lanternOnlyMotion.clips = lanternOnlyMotion.clips.filter(
    (c) => c.id === "lantern-idle",
  );
  const sha1 = await motionChecksum(lanternOnlyMotion);
  const hiddenLanternScene = structuredClone(bundle.scene);
  if (hiddenLanternScene.layouts.portrait?.placements.lantern) {
    hiddenLanternScene.layouts.portrait.placements.lantern.visible = false;
  }
  hiddenLanternScene.animation = {
    ...(hiddenLanternScene.animation ?? {
      motion: sha1,
      pictures: [],
      fitted: [],
    }),
    motion: sha1,
  };

  await mountMockStore(page, {
    ...bundle,
    scene: hiddenLanternScene,
    motion: lanternOnlyMotion,
    motionChecksum: sha1,
    title: "Starlight Meadow",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");

  // Playing in Landscape.
  await expect(
    page.getByRole("button", { name: "Pause everything" }),
  ).toBeEnabled();
  await page.waitForTimeout(220);
  const landStats1 = await page.evaluate(() =>
    window.__animatica?.getLiveStats(),
  );
  expect(landStats1?.clockMs ?? 0).toBeGreaterThan(50);

  // Switch to Portrait while playing: Play must be disabled and zero draws happen after layout switch.
  await page.getByRole("radio", { name: "Portrait" }).click();
  await expect(
    page.getByRole("button", { name: "Play everything" }),
  ).toBeDisabled();
  await page.waitForTimeout(80);
  const portStart = await page.evaluate(() =>
    window.__animatica?.getLiveStats(),
  );
  const portShot1 = await page.locator(".stage-canvas canvas").screenshot();
  await page.waitForTimeout(450);
  const portEnd = await page.evaluate(() => window.__animatica?.getLiveStats());
  const portShot2 = await page.locator(".stage-canvas canvas").screenshot();
  expect(portEnd?.drawCount).toBe(portStart?.drawCount);
  expect(portEnd?.clockMs).toBe(portStart?.clockMs);
  expect(Buffer.compare(portShot1, portShot2)).toBe(0);

  // Switch back to Landscape: resumes playing from where clock stopped.
  await page.getByRole("radio", { name: "Landscape" }).click();
  await expect(
    page.getByRole("button", { name: "Pause everything" }),
  ).toBeEnabled();
  const backPlayingStart = await page.evaluate(() =>
    window.__animatica?.getLiveStats(),
  );
  expect(backPlayingStart?.clockMs ?? -1).toBeGreaterThanOrEqual(
    (portEnd?.clockMs ?? 0) - 1,
  );
  await page.waitForTimeout(250);
  const backPlayingAfter = await page.evaluate(() =>
    window.__animatica?.getLiveStats(),
  );
  expect(backPlayingAfter?.drawCount ?? 0).toBeGreaterThan(
    backPlayingStart?.drawCount ?? 0,
  );
  expect(backPlayingAfter?.clockMs ?? 0).toBeGreaterThan(
    backPlayingStart?.clockMs ?? 0,
  );

  // Now pause in Landscape, switch to Portrait and back: stays paused at exact clock with zero extra draws.
  await page.getByRole("button", { name: "Pause everything" }).click();
  await expect(
    page.getByRole("button", { name: "Play everything" }),
  ).toBeEnabled();
  const pausedClock = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.clockMs ?? -1,
  );
  await page.getByRole("radio", { name: "Portrait" }).click();
  await expect(
    page.getByRole("button", { name: "Play everything" }),
  ).toBeDisabled();
  await page.waitForTimeout(80);
  const portPausedStart = await page.evaluate(() =>
    window.__animatica?.getLiveStats(),
  );
  await page.waitForTimeout(300);
  const portPausedEnd = await page.evaluate(() =>
    window.__animatica?.getLiveStats(),
  );
  expect(portPausedEnd?.drawCount).toBe(portPausedStart?.drawCount);

  await page.getByRole("radio", { name: "Landscape" }).click();
  await expect(
    page.getByRole("button", { name: "Play everything" }),
  ).toBeEnabled();
  await page.waitForTimeout(80);
  const landPausedStart = await page.evaluate(() =>
    window.__animatica?.getLiveStats(),
  );
  await page.waitForTimeout(300);
  const landPausedEnd = await page.evaluate(() =>
    window.__animatica?.getLiveStats(),
  );
  expect(landPausedEnd?.drawCount).toBe(landPausedStart?.drawCount);
  expect(landPausedEnd?.clockMs).toBe(pausedClock);

  // 2. Sequence idle with one hidden block (lantern) and one visible block (guardian) keeps playing in Portrait.
  const seqMotion = structuredClone(bundle.motion);
  const lanternClip = seqMotion.clips.find((c) => c.id === "lantern-idle");
  const guardianClip = seqMotion.clips.find((c) => c.id === "guardian-idle");
  expect(lanternClip && guardianClip).toBeTruthy();
  if (!lanternClip || !guardianClip) return;
  lanternClip.name = "lantern-step";
  guardianClip.name = "guardian-step";
  seqMotion.clips = [
    lanternClip,
    guardianClip,
    {
      kind: "sequence",
      id: "mixed-seq-idle",
      name: "idle",
      length: 2400,
      blocks: [
        { id: "b-lantern", clipId: lanternClip.id, start: 0, length: 2400 },
        { id: "b-guardian", clipId: guardianClip.id, start: 0, length: 2400 },
      ],
      markers: [],
    },
  ];
  const sha2 = await motionChecksum(seqMotion);
  const seqScene = structuredClone(hiddenLanternScene);
  seqScene.animation = {
    ...(seqScene.animation ?? { motion: sha2, pictures: [], fitted: [] }),
    motion: sha2,
  };
  await page.unrouteAll();
  await mountMockStore(page, {
    ...bundle,
    scene: seqScene,
    motion: seqMotion,
    motionChecksum: sha2,
    title: "Starlight Meadow",
  });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await page.getByRole("radio", { name: "Portrait" }).click();
  await expect(
    page.getByRole("button", { name: "Pause everything" }),
  ).toBeEnabled();
  const seqDraws1 = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.drawCount ?? 0,
  );
  await page.waitForTimeout(250);
  const seqDraws2 = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.drawCount ?? 0,
  );
  expect(seqDraws2).toBeGreaterThan(seqDraws1);
  await page.getByRole("button", { name: "Pause everything" }).click();
  await page.evaluate(() => window.__animatica?.seek(100));
  const seqShotA = await page.locator(".stage-canvas canvas").screenshot();
  await page.evaluate(() => window.__animatica?.seek(900));
  const seqShotB = await page.locator(".stage-canvas canvas").screenshot();
  expect(Buffer.compare(seqShotA, seqShotB)).not.toBe(0);
});

test("picture read warning says 'The scene is shown at rest.' when nothing else can play and updates across layout switches", async ({
  page,
}) => {
  const bundle = loadSampleBundle();

  // 1. Only idle clip is lantern-idle and lantern-1 picture is broken -> Play disabled & "The scene is shown at rest."
  const lanternOnlyMotion = structuredClone(bundle.motion);
  lanternOnlyMotion.clips = lanternOnlyMotion.clips.filter(
    (c) => c.id === "lantern-idle",
  );
  const sha = await motionChecksum(lanternOnlyMotion);
  const scene = structuredClone(bundle.scene);
  if (scene.layouts.portrait?.placements.lantern) {
    scene.layouts.portrait.placements.lantern.visible = false;
  }
  scene.animation = {
    ...(scene.animation ?? { motion: sha, pictures: [], fitted: [] }),
    motion: sha,
  };

  const brokenLanternBytes = new Map(bundle.pictureBytes);
  brokenLanternBytes.delete("lantern-1");
  await mountMockStore(page, {
    ...bundle,
    scene,
    motion: lanternOnlyMotion,
    motionChecksum: sha,
    pictureBytes: brokenLanternBytes,
    title: "Starlight Meadow",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(
    page.getByRole("button", { name: "Play everything" }),
  ).toBeDisabled();
  const warn1 = page.locator(".details .warnbox").first();
  await expect(warn1).toContainText("Hanging lantern can’t be read.");
  await expect(warn1).toContainText("The scene is shown at rest.");
  await expect(warn1).not.toContainText("The rest of the scene plays.");

  // 2. Break still signpost-1 while lantern-idle works in Landscape but is hidden in Portrait:
  // banner flips between "The rest of the scene plays." and "The scene is shown at rest." with the layout.
  const brokenSignpostBytes = new Map(bundle.pictureBytes);
  brokenSignpostBytes.delete("signpost-1");
  await page.unrouteAll();
  await mountMockStore(page, {
    ...bundle,
    scene,
    motion: lanternOnlyMotion,
    motionChecksum: sha,
    pictureBytes: brokenSignpostBytes,
    title: "Starlight Meadow",
  });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(
    page.getByRole("button", { name: "Pause everything" }),
  ).toBeEnabled();
  await expect(page.locator(".details .warnbox").first()).toContainText(
    "Stone signpost can’t be read. The rest of the scene plays.",
  );

  await page.getByRole("radio", { name: "Portrait" }).click();
  await expect(
    page.getByRole("button", { name: "Play everything" }),
  ).toBeDisabled();
  await expect(page.locator(".details .warnbox").first()).toContainText(
    "Stone signpost can’t be read. The scene is shown at rest.",
  );

  await page.getByRole("radio", { name: "Landscape" }).click();
  await expect(
    page.getByRole("button", { name: "Pause everything" }),
  ).toBeEnabled();
  await expect(page.locator(".details .warnbox").first()).toContainText(
    "Stone signpost can’t be read. The rest of the scene plays.",
  );
});

test("sequence with crown-win at fixed reel (2,1) moves even when crown is not in grid", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  const crownWin = bundle.motion.clips.find((c) => c.id === "crown-win");
  expect(crownWin).toBeTruthy();
  if (!crownWin) return;
  const stepClip = structuredClone(crownWin);
  stepClip.name = "crown-step";
  const motion: MotionDocument = {
    ...structuredClone(bundle.motion),
    clips: [
      stepClip,
      {
        kind: "sequence",
        id: "fixed-reel-seq",
        name: "idle",
        length: 1200,
        blocks: [
          {
            id: "b-crown",
            clipId: stepClip.id,
            start: 0,
            length: 1200,
            place: { kind: "reel", column: 2, row: 1 },
          },
        ],
        markers: [],
      },
    ],
  };
  const sha = await motionChecksum(motion);
  const scene = structuredClone(bundle.scene);
  scene.grid.symbols = scene.grid.symbols.map((s) =>
    s === "crown" ? "acorn" : s,
  );
  scene.animation = {
    ...(scene.animation ?? { motion: sha, pictures: [], fitted: [] }),
    motion: sha,
  };

  await mountMockStore(page, {
    ...bundle,
    scene,
    motion,
    motionChecksum: sha,
    title: "Starlight Meadow",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(
    page.getByRole("button", { name: "Pause everything" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Pause everything" }).click();
  await page.getByRole("button", { name: "What moves" }).click();
  await page.evaluate(() => window.__animatica?.seek(100));
  const shotA = await page.locator(".stage-canvas canvas").screenshot();
  await page.evaluate(() => window.__animatica?.seek(600));
  const shotB = await page.locator(".stage-canvas canvas").screenshot();
  expect(Buffer.compare(shotA, shotB)).not.toBe(0);
});

test("frames clip on visible prop child lantern-art renders at the same place as lantern", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  const coinBase = bundle.motion.clips.find((c) => c.id === "coin-spin");
  expect(coinBase?.kind).toBe("frames");
  if (!coinBase || coinBase.kind !== "frames") return;

  const makeForPlace = async (elementId: string) => {
    const motion: MotionDocument = {
      ...structuredClone(bundle.motion),
      clips: [
        {
          ...structuredClone(coinBase),
          name: "idle",
          place: { kind: "element", id: elementId },
        },
      ],
    };
    const sha = await motionChecksum(motion);
    const scene = structuredClone(bundle.scene);
    scene.animation = {
      ...(scene.animation ?? { motion: sha, pictures: [], fitted: [] }),
      motion: sha,
    };
    return { scene, motion, sha };
  };

  // Capture with place = lantern (parent prop, same front container as Mechanaria).
  const onProp = await makeForPlace("lantern");
  await mountMockStore(page, {
    ...bundle,
    scene: onProp.scene,
    motion: onProp.motion,
    motionChecksum: onProp.sha,
    title: "Starlight Meadow",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(
    page.getByRole("button", { name: "Pause everything" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Pause everything" }).click();
  await page.getByRole("button", { name: "What moves" }).click();
  await page.evaluate(() => window.__animatica?.seek(250));
  const propShot = await page.locator(".stage-canvas canvas").screenshot();

  // Capture with place = lantern-art (visible artwork child of prop).
  const onChild = await makeForPlace("lantern-art");
  await page.unrouteAll();
  await mountMockStore(page, {
    ...bundle,
    scene: onChild.scene,
    motion: onChild.motion,
    motionChecksum: onChild.sha,
    title: "Starlight Meadow",
  });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(
    page.getByRole("button", { name: "Pause everything" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Pause everything" }).click();
  await page.getByRole("button", { name: "What moves" }).click();
  await page.evaluate(() => window.__animatica?.seek(250));
  const childShot = await page.locator(".stage-canvas canvas").screenshot();
  await page.evaluate(() => window.__animatica?.seek(550));
  const childShotLater = await page
    .locator(".stage-canvas canvas")
    .screenshot();

  expect(Buffer.compare(childShot, childShotLater)).not.toBe(0);
  expect(Buffer.compare(childShot, propShot)).toBe(0);
});

test("frames clip attached to a group whose four children are all hidden stays visible and playing", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  const coinBase = bundle.motion.clips.find((c) => c.id === "coin-spin");
  expect(coinBase?.kind).toBe("frames");
  if (!coinBase || coinBase.kind !== "frames") return;

  const motion: MotionDocument = {
    ...structuredClone(bundle.motion),
    clips: [
      {
        ...structuredClone(coinBase),
        name: "idle",
        place: { kind: "element", id: "reels-group" },
      },
    ],
  };
  const sha = await motionChecksum(motion);
  const scene = structuredClone(bundle.scene);
  for (const childId of [
    "reel-frame",
    "reel-overlay",
    "reel-cells",
    "reel-panel",
  ]) {
    const p = scene.layouts.landscape.placements[childId];
    if (p) p.visible = false;
  }
  scene.animation = {
    ...(scene.animation ?? { motion: sha, pictures: [], fitted: [] }),
    motion: sha,
  };

  await mountMockStore(page, {
    ...bundle,
    scene,
    motion,
    motionChecksum: sha,
    title: "Starlight Meadow",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(
    page.getByRole("button", { name: "Pause everything" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Pause everything" }).click();
  await page.getByRole("button", { name: "What moves" }).click();
  await page.evaluate(() => window.__animatica?.seek(100));
  const shotA = await page.locator(".stage-canvas canvas").screenshot();
  await page.evaluate(() => window.__animatica?.seek(450));
  const shotB = await page.locator(".stage-canvas canvas").screenshot();
  expect(Buffer.compare(shotA, shotB)).not.toBe(0);
});

test("sole idle particles from a broken frames sheet disables Play, emits zero draws, and says 'The scene is shown at rest.'", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  const motion: MotionDocument = {
    ...structuredClone(bundle.motion),
    clips: [
      {
        kind: "effect",
        id: "coin-particles",
        name: "idle",
        place: { kind: "screen" },
        length: 1500,
        recipe: {
          kind: "particles",
          emission: { kind: "stream", rate: 12 },
          life: [400, 900],
          speed: [20, 60],
          angle: [0, 6.28],
          drag: 0,
          gravity: 40,
          spin: [0, 0],
          size: [[0, 32]],
          opacity: [
            [0, 1],
            [1, 0],
          ],
          color: [[0, 0xffffff]],
          sprite: {
            kind: "frames",
            sheet: "coin-spin-sheet",
            count: 8,
            columns: 4,
            fps: 12,
          },
        },
      },
    ],
  };
  const sha = await motionChecksum(motion);
  const scene = structuredClone(bundle.scene);
  scene.animation = {
    ...(scene.animation ?? { motion: sha, pictures: [], fitted: [] }),
    motion: sha,
  };
  const brokenBytes = new Map(bundle.pictureBytes);
  brokenBytes.delete("coin-spin-sheet");

  await mountMockStore(page, {
    ...bundle,
    scene,
    motion,
    motionChecksum: sha,
    pictureBytes: brokenBytes,
    title: "Starlight Meadow",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(
    page.getByRole("button", { name: "Play everything" }),
  ).toBeDisabled();
  const draws1 = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.drawCount ?? 0,
  );
  await page.waitForTimeout(350);
  const draws2 = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.drawCount ?? 0,
  );
  expect(draws2).toBe(draws1);
  const warn = page.locator(".details .warnbox").first();
  await expect(warn).toContainText("The scene is shown at rest.");
  await expect(warn).not.toContainText("The rest of the scene plays.");
});

test("nested empty groups draw outer group in front of inner group regardless of element record order", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  const sharpMod = await import("sharp");
  const sharp = sharpMod.default;
  const makeSolidPng = async (r: number, g: number, b: number) =>
    sharp({
      create: {
        width: 64,
        height: 64,
        channels: 4,
        background: { r, g, b, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

  const cyanPng = await makeSolidPng(0, 255, 255);
  const magentaPng = await makeSolidPng(255, 0, 255);

  const runWithOrder = async (outerFirst: boolean) => {
    const scene = structuredClone(bundle.scene);
    for (const childId of [
      "reel-frame",
      "reel-overlay",
      "reel-cells",
      "reel-panel",
    ]) {
      const p = scene.layouts.landscape.placements[childId];
      if (p) p.visible = false;
    }
    scene.hierarchy.roots = scene.hierarchy.roots.map((id) =>
      id === "reels-group" ? "outer-reels-group" : id,
    );
    const defaultPlacement = {
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      visible: true,
    };
    scene.layouts.landscape.placements["outer-reels-group"] = {
      ...defaultPlacement,
    };
    if (scene.layouts.portrait) {
      scene.layouts.portrait.placements["outer-reels-group"] = {
        ...defaultPlacement,
      };
    }
    const outerRecord = {
      id: "outer-reels-group",
      name: "Outer reels",
      kind: "group" as const,
      children: ["reels-group"],
    };
    const innerIdx = scene.hierarchy.elements.findIndex(
      (e) => e.id === "reels-group",
    );
    expect(innerIdx).toBeGreaterThanOrEqual(0);
    if (outerFirst) {
      scene.hierarchy.elements.splice(innerIdx, 0, outerRecord);
    } else {
      scene.hierarchy.elements.splice(innerIdx + 1, 0, outerRecord);
    }

    const motion: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [
        {
          kind: "frames",
          id: "outer-frames",
          name: "outer",
          place: { kind: "element", id: "outer-reels-group" },
          length: 1000,
          sheet: "solid-cyan",
          count: 1,
          columns: 1,
          fps: 1,
          repeat: true,
        },
        {
          kind: "frames",
          id: "inner-frames",
          name: "inner",
          place: { kind: "element", id: "reels-group" },
          length: 1000,
          sheet: "solid-magenta",
          count: 1,
          columns: 1,
          fps: 1,
          repeat: true,
        },
        {
          kind: "sequence",
          id: "nested-empty-seq",
          name: "idle",
          length: 1000,
          blocks: [
            { id: "b-outer", clipId: "outer-frames", start: 0, length: 1000 },
            { id: "b-inner", clipId: "inner-frames", start: 0, length: 1000 },
          ],
          markers: [],
        },
      ],
    };
    const sha = await motionChecksum(motion);
    scene.animation = {
      motion: sha,
      pictures: ["solid-cyan", "solid-magenta"],
      fitted: [],
    };
    const pictureBytes = new Map(bundle.pictureBytes);
    pictureBytes.set("solid-cyan", cyanPng);
    pictureBytes.set("solid-magenta", magentaPng);
    const pictureFiles = {
      ...bundle.pictureFiles,
      "solid-cyan": {
        file: "images/solid-cyan.png",
        bytes: cyanPng.byteLength,
      },
      "solid-magenta": {
        file: "images/solid-magenta.png",
        bytes: magentaPng.byteLength,
      },
    };

    await page.unrouteAll();
    await mountMockStore(page, {
      scene,
      motion,
      motionChecksum: sha,
      pictureFiles,
      pictureBytes,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await page.getByRole("button", { name: "Pause everything" }).click();
    await page.getByRole("button", { name: "What moves" }).click();
    await page.evaluate(() => window.__animatica?.seek(100));
    const png = await page.locator(".stage-canvas canvas").screenshot();
    const { data, info } = await sharp(png)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    // Center of reels-group (roughly canvas center).
    const cx = Math.floor(info.width / 2);
    const cy = Math.floor(info.height / 2);
    const offset = (cy * info.width + cx) * 4;
    return {
      png,
      centerRgb: [data[offset], data[offset + 1], data[offset + 2]],
    };
  };

  const innerFirst = await runWithOrder(false);
  const outerFirst = await runWithOrder(true);

  expect(innerFirst.centerRgb[0] ?? 255).toBeLessThan(30);
  expect(innerFirst.centerRgb[1] ?? 0).toBeGreaterThan(220);
  expect(innerFirst.centerRgb[2] ?? 0).toBeGreaterThan(220);
  expect(outerFirst.centerRgb[0] ?? 255).toBeLessThan(30);
  expect(outerFirst.centerRgb[1] ?? 0).toBeGreaterThan(220);
  expect(outerFirst.centerRgb[2] ?? 0).toBeGreaterThan(220);
  expect(Buffer.compare(innerFirst.png, outerFirst.png)).toBe(0);
});

test("figure blinks with a named picture in both faces, and a broken named picture rests only that figure while naming it in the panel", async ({
  page,
}) => {
  const { default: sharp } = await import("sharp");
  const bundle = loadSampleBundle();
  const guardianVariant = bundle.scene.variants.find(
    (v) => v.id === "guardian-1",
  );
  expect(guardianVariant).toBeDefined();
  if (!guardianVariant) return;
  const { width, height } = guardianVariant.crop.output;
  // Build a contrasting closed-eyes picture (bright magenta face patch) of exact guardian output size.
  const closedPng = await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 255, g: 0, b: 220, alpha: 1 },
    },
  })
    .png()
    .toBuffer();

  const buildBlinkPayload = async (closedBytes: Buffer) => {
    const scene = structuredClone(bundle.scene);
    const motion = structuredClone(bundle.motion);
    const guardianRig = motion.rigs.find(
      (r) => r.target.kind === "element" && r.target.id === "guardian",
    );
    expect(guardianRig).toBeDefined();
    if (!guardianRig) throw new Error("guardian rig missing");
    const firstPart = guardianRig.parts[0];
    if (!firstPart) throw new Error("guardian part missing");
    firstPart.pictures = {
      closed: { pictureId: "guardian-closed" },
    };
    const guardianIdle = motion.clips.find((c) => c.id === "guardian-idle");
    expect(guardianIdle?.kind).toBe("movement");
    if (guardianIdle?.kind !== "movement")
      throw new Error("guardian-idle missing");
    // Length 2800 ms: closed between 700 ms (0.25) and 1820 ms (0.65), open at 200 ms and 2200 ms.
    guardianIdle.pictures = [
      {
        partId: firstPart.id,
        keys: [
          { at: 0.25, picture: "closed" },
          { at: 0.65, picture: null },
        ],
      },
    ];
    const sha = await motionChecksum(motion);
    const prevAnimation = scene.animation;
    if (!prevAnimation) throw new Error("scene.animation missing");
    scene.animation = {
      ...prevAnimation,
      motion: sha,
      // Do NOT list guardian-closed in scene.animation.pictures: app must find it via rigPictureIds.
      pictures: prevAnimation.pictures.filter((id) => id !== "guardian-closed"),
    };
    const pictureBytes = new Map(bundle.pictureBytes);
    pictureBytes.set("guardian-closed", closedBytes);
    const pictureFiles = {
      ...bundle.pictureFiles,
      "guardian-closed": {
        file: "images/guardian-closed.png",
        bytes: closedBytes.byteLength,
      },
    };
    return { scene, motion, motionChecksum: sha, pictureFiles, pictureBytes };
  };

  const countMagenta = async (png: Buffer) => {
    const { data, info } = await sharp(png)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let rightMagenta = 0;
    let leftMagenta = 0;
    for (let y = 0; y < info.height; y++) {
      for (let x = 0; x < info.width; x++) {
        const i = (y * info.width + x) * 4;
        const r = data[i] ?? 0;
        const g = data[i + 1] ?? 0;
        const b = data[i + 2] ?? 0;
        if (r > 200 && g < 60 && b > 170) {
          if (x >= info.width * 0.65) rightMagenta++;
          else if (x < info.width * 0.5) leftMagenta++;
        }
      }
    }
    return {
      rightMagenta,
      leftMagenta,
      data,
      width: info.width,
      height: info.height,
    };
  };

  // 1. Working named picture: open at 200 ms, closed (magenta) at 1200 ms in guardian's place, open at 2200 ms.
  const working = await buildBlinkPayload(closedPng);
  await mountMockStore(page, { ...working, title: "Starlight Meadow" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(page.locator(".details .warnbox")).toHaveCount(0);
  await page.getByRole("button", { name: "Pause everything" }).click();
  await page.getByRole("button", { name: "What moves" }).click();

  await page.evaluate(() => window.__animatica?.seek(200));
  const before = await countMagenta(
    await page.locator(".stage-canvas canvas").screenshot(),
  );
  await page.evaluate(() => window.__animatica?.seek(1200));
  const during = await countMagenta(
    await page.locator(".stage-canvas canvas").screenshot(),
  );
  await page.evaluate(() => window.__animatica?.seek(2200));
  const after = await countMagenta(
    await page.locator(".stage-canvas canvas").screenshot(),
  );

  expect(before.rightMagenta).toBe(0);
  expect(before.leftMagenta).toBe(0);
  expect(during.rightMagenta).toBeGreaterThan(500);
  expect(during.leftMagenta).toBe(0);
  expect(after.rightMagenta).toBe(0);
  expect(after.leftMagenta).toBe(0);

  // 2. Broken closed-eyes picture: panel names guardian-closed, guardian rests, rest of scene still plays.
  const broken = await buildBlinkPayload(
    Buffer.from("corrupt-closed-eyes-png", "utf8"),
  );
  await page.unrouteAll();
  await mountMockStore(page, { ...broken, title: "Starlight Meadow" });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await expect(page.locator(".details .warnbox")).toContainText(
    "guardian-closed",
  );
  await expect(page.locator(".details .warnbox")).toContainText(
    "can’t be read.",
  );
  await expect(page.locator(".details .warnbox")).toContainText(
    "The rest of the scene plays.",
  );

  await page.getByRole("button", { name: "Pause everything" }).click();
  await page.getByRole("button", { name: "What moves" }).click();
  await page.evaluate(() => window.__animatica?.seek(200));
  const broken200 = await countMagenta(
    await page.locator(".stage-canvas canvas").screenshot(),
  );
  await page.evaluate(() => window.__animatica?.seek(1200));
  const broken1200 = await countMagenta(
    await page.locator(".stage-canvas canvas").screenshot(),
  );

  expect(broken200.rightMagenta).toBe(0);
  expect(broken1200.rightMagenta).toBe(0);

  // Guardian (far right) rests identically between 200 ms and 1200 ms, while rest of scene (left/center) moves!
  let guardianDiffPixels = 0;
  let restDiffPixels = 0;
  for (let y = 0; y < broken200.height; y++) {
    for (let x = 0; x < broken200.width; x++) {
      const i = (y * broken200.width + x) * 4;
      const diff =
        Math.abs((broken200.data[i] ?? 0) - (broken1200.data[i] ?? 0)) +
        Math.abs((broken200.data[i + 1] ?? 0) - (broken1200.data[i + 1] ?? 0)) +
        Math.abs((broken200.data[i + 2] ?? 0) - (broken1200.data[i + 2] ?? 0));
      if (diff > 10) {
        if (x >= broken200.width * 0.78) guardianDiffPixels++;
        else if (x < broken200.width * 0.65) restDiffPixels++;
      }
    }
  }
  expect(guardianDiffPixels).toBe(0);
  expect(restDiffPixels).toBeGreaterThan(200);
});

test("Item M: stage labels re-layout after a late web font arrives so tags stay inside the scene", async ({
  page,
}) => {
  const bundle = loadSampleBundle();
  const longScene = structuredClone(bundle.scene);
  const lanternEl = longScene.hierarchy.elements.find(
    (e) => e.id === "lantern",
  );
  if (lanternEl) {
    lanternEl.name =
      "Extremely Long Ornamental Hanging Brass Meadow Lantern With Seven Enchanted Glass Panes";
  }
  const foxEl = longScene.hierarchy.elements.find((e) => e.id === "guardian");
  if (foxEl) {
    foxEl.name =
      "Pip the Exceptionally Adventurous Starlight Meadow Fox Guardian";
  }
  await mountMockStore(page, {
    ...bundle,
    scene: longScene,
    title: "Starlight Meadow",
  });
  await page.route(/\.woff2/, async (route) => {
    await new Promise((r) => setTimeout(r, 700));
    await route.continue();
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await page.evaluate(() => document.fonts.ready);
  await assertNoTagOverlapAndInBounds(page);
});
