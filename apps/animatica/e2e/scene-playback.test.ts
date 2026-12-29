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

  // 5. Resuming from pause continues without jumping (clock >= pausedClock1, small delta).
  await page.evaluate((t) => window.__animatica?.seek(t), pausedClock1);
  await page.getByRole("button", { name: "Play everything" }).click();
  await page.waitForTimeout(180);
  const resumedClock = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.clockMs ?? 0,
  );
  expect(resumedClock).toBeGreaterThan(pausedClock1);
  expect(resumedClock - pausedClock1).toBeLessThan(600);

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

  // On phone, the warning tag hides the longer "can't play" words so it doesn't cover the reels.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("radio", { name: "Landscape" }).click();
  const foxTag = page.locator('.hit[data-target="element:guardian"] .tag');
  await expect(foxTag.locator(".wn")).toBeVisible();
  await expect(foxTag.locator(".warn-text")).toBeHidden();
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
    pictureFiles,
    pictureBytes,
    title: "Pocket Lines",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");

  // All elements are still: zero .tag initially, only .pin.off marks.
  await expect(page.locator(".stage-hits .hit .tag")).toHaveCount(0);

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
    "Spin button, face, prop, still",
  );
  await expect(spinHit.locator(".tag")).toContainText(
    "Spin button, face · still",
  );
  await assertNoTagOverlapAndInBounds(page);

  // Also check at 390x844 phone width.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(80);
  await expect(spinHit.locator(".tag")).toContainText(
    "Spin button, face · still",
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
