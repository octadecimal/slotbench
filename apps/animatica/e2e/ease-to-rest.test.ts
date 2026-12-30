import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  motionChecksum,
  readMotion,
  type Clip,
  type MotionDocument,
} from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { z } from "zod";

const sampleRoot = resolve(import.meta.dirname, "../sample");
const RETAINED_PLAY_ROUNDS = 30;

const manifestSchema = z.object({
  images: z.record(
    z.string(),
    z.object({ levels: z.tuple([z.object({ file: z.string() })]) }),
  ),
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
  return { scene, motion, motionChecksum: sha, pictureFiles, pictureBytes };
}

function makeShiftClip(
  id: string,
  name: string,
  dx: number,
  length: number,
  loop = false,
): Clip {
  return {
    kind: "movement",
    id,
    name,
    target: { kind: "element", id: "guardian" },
    length,
    hold: 0,
    easing: "even",
    strength: 1,
    whole: [
      { at: 0, pose: [dx, 0, 0, 1, 1] },
      { at: 1, pose: [dx, 0, 0, 1, 1] },
    ],
    bones: [],
    ...(loop ? { loop: { start: 0, end: length } } : {}),
  };
}

async function mountNoIdleFixture(page: Page) {
  const bundle = loadSampleBundle();
  const holdClip = makeShiftClip("guardian-hold", "hold", 90, 400);
  const shiftRight = makeShiftClip("guardian-right", "shift right", 90, 1200);
  const shiftLeft = makeShiftClip("guardian-left", "shift left", -90, 1200);
  const shiftLoop = makeShiftClip("guardian-loop", "shift loop", 90, 800, true);
  const coinSpin = bundle.motion.clips.find((c) => c.id === "coin-spin");
  const motion: MotionDocument = {
    ...bundle.motion,
    clips: [
      holdClip,
      shiftRight,
      shiftLeft,
      shiftLoop,
      ...(coinSpin ? [coinSpin] : []),
    ],
  };
  const sha = await motionChecksum(motion);
  const scene: BuiltScene = {
    ...bundle.scene,
    animation: bundle.scene.animation
      ? { ...bundle.scene.animation, motion: sha }
      : undefined,
  };
  let savedMotion: MotionDocument | undefined = structuredClone(motion);
  let savedScene: BuiltScene = structuredClone(scene);
  let savedChecksum: string | undefined = sha;
  let rev = 1;

  const putSchema = z.object({ motion: z.unknown().optional() });
  await page.route("**/scene-store", async (route) => {
    if (route.request().method() === "PUT") {
      const parsed = putSchema.parse(route.request().postDataJSON());
      savedMotion =
        parsed.motion !== undefined ? readMotion(parsed.motion) : undefined;
      savedChecksum = savedMotion
        ? await motionChecksum(savedMotion)
        : undefined;
      if (savedScene.animation && savedChecksum) {
        savedScene = {
          ...savedScene,
          animation: { ...savedScene.animation, motion: savedChecksum },
        };
      }
      rev += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          revision: `rev-${rev.toString()}`,
          ...(savedChecksum !== undefined
            ? { motionChecksum: savedChecksum }
            : {}),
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
        revision: `rev-${rev.toString()}`,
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
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: bytes,
    });
  });
}

async function snap(page: Page): Promise<string> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>(".stage-canvas canvas");
    return c ? c.toDataURL() : "";
  });
}

async function liveStats(page: Page) {
  return page.evaluate(() => window.__animatica?.getLiveStats());
}

test("Escape, choosing another element, leaving Solo, and natural end ease or cut to exact rest and stop drawing at fixed clock times", async ({
  page,
}) => {
  await page.clock.install();
  await mountNoIdleFixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await page.clock.pauseAt(Date.now() + 10_000);
  await page.clock.runFor(64);

  const restShot = await snap(page);
  const foxRow = page
    .locator(".rail-list button.rail-row", { hasText: "Pip the fox" })
    .first();
  const lanternRow = page
    .locator(".rail-list button.rail-row", { hasText: "Hanging lantern" })
    .first();
  const rightBtn = page.locator(".crow .clip", { hasText: "shift right" });
  const holdBtn = page.locator(".crow .clip", { hasText: "hold" });
  const loopBtn = page.locator(".crow .clip", { hasText: "shift loop" });

  // 1. Escape eases to rest over 120 ms, ends at exact rest, then stops drawing.
  await foxRow.click();
  await rightBtn.click();
  await page.clock.runFor(240);
  const peakShot = await snap(page);
  expect(peakShot).not.toBe(restShot);

  await page.keyboard.press("Escape");
  await page.clock.runFor(48);
  const midEsc = await snap(page);
  expect(midEsc).not.toBe(restShot);
  expect(midEsc).not.toBe(peakShot);

  await page.clock.runFor(96);
  expect(await snap(page)).toBe(restShot);
  const drawsAfterEsc = (await liveStats(page))?.drawCount ?? -1;
  await page.clock.runFor(320);
  expect((await liveStats(page))?.drawCount).toBe(drawsAfterEsc);

  // 2. Choosing another element eases to rest over 120 ms, ends at exact rest, and stops drawing.
  await foxRow.click();
  await rightBtn.click();
  await page.clock.runFor(240);
  expect(await snap(page)).not.toBe(restShot);

  await lanternRow.click();
  await page.clock.runFor(48);
  const midSelect = await snap(page);
  expect(midSelect).not.toBe(restShot);
  expect(midSelect).not.toBe(peakShot);

  await page.clock.runFor(96);
  expect(await snap(page)).toBe(restShot);
  const drawsAfterSelect = (await liveStats(page))?.drawCount ?? -1;
  await page.clock.runFor(320);
  expect((await liveStats(page))?.drawCount).toBe(drawsAfterSelect);

  // 3. Leaving Solo while a stopped clip is easing ends at exact rest and stops drawing.
  await foxRow.click();
  const soloBtn = page.getByRole("button", { name: /^Solo/ });
  await soloBtn.click();
  await loopBtn.click();
  await page.clock.runFor(240);
  // Stop repeating clip by leaving its panel, then leave Solo immediately while easing.
  await page.locator(".panel-back").click();
  await soloBtn.click();
  await page.clock.runFor(48);
  expect(await snap(page)).not.toBe(restShot);
  await page.clock.runFor(96);
  expect(await snap(page)).toBe(restShot);
  const drawsAfterSolo = (await liveStats(page))?.drawCount ?? -1;
  await page.clock.runFor(320);
  expect((await liveStats(page))?.drawCount).toBe(drawsAfterSolo);

  // 4. Natural end stays a cut (no extra 120 ms easing) and draws 0 frames during the 0.5 s pause.
  await holdBtn.click();
  await page.clock.runFor(240);
  expect(await snap(page)).not.toBe(restShot);
  // Advance just past 400 ms duration (240 + 176 = 416 ms, well under 400 + 120 ms).
  await page.clock.runFor(176);
  expect(await snap(page)).toBe(restShot);
  const drawsDuringPauseStart = (await liveStats(page))?.drawCount ?? -1;
  await page.clock.runFor(320);
  expect((await liveStats(page))?.drawCount).toBe(drawsDuringPauseStart);
  await page.locator(".panel-back").click();
  const drawsAfterNatural = (await liveStats(page))?.drawCount ?? -1;
  await page.clock.runFor(320);
  expect((await liveStats(page))?.drawCount).toBe(drawsAfterNatural);
});

test("clicking another clip, layout change, Undo of a playing clip, and seek (including before forget) settle to exact pictures", async ({
  page,
}) => {
  await page.clock.install();
  await mountNoIdleFixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await page.clock.pauseAt(Date.now() + 10_000);
  await page.clock.runFor(64);

  const landRest = await snap(page);
  await page.getByRole("radio", { name: "Portrait" }).click();
  await page.clock.runFor(64);
  const portRest = await snap(page);
  await page.getByRole("radio", { name: "Landscape" }).click();
  await page.clock.runFor(64);

  const foxRow = page
    .locator(".rail-list button.rail-row", { hasText: "Pip the fox" })
    .first();
  const rightBtn = page.locator(".crow .clip", { hasText: "shift right" });
  const leftBtn = page.locator(".crow .clip", { hasText: "shift left" });

  // 1. Click another clip on the same element -> blends cleanly and stops at rest on Escape.
  await foxRow.click();
  await rightBtn.click();
  await page.clock.runFor(240);
  const rightShot = await snap(page);
  expect(rightShot).not.toBe(landRest);

  await page.locator(".panel-back").click();
  await leftBtn.click();
  await page.clock.runFor(48);
  const midSwitch = await snap(page);
  expect(midSwitch).not.toBe(rightShot);
  await page.clock.runFor(192);
  const leftShot = await snap(page);
  expect(leftShot).not.toBe(landRest);
  expect(leftShot).not.toBe(rightShot);
  expect(midSwitch).not.toBe(leftShot);

  await page.keyboard.press("Escape");
  await page.clock.runFor(160);
  expect(await snap(page)).toBe(landRest);

  // 2. Layout change mid-ease settles cleanly to Portrait rest and stops drawing.
  await foxRow.click();
  await rightBtn.click();
  await page.clock.runFor(240);
  await page.keyboard.press("Escape");
  await page.clock.runFor(48);
  expect(await snap(page)).not.toBe(landRest);

  await page.getByRole("radio", { name: "Portrait" }).click();
  await page.clock.runFor(64);
  expect(await snap(page)).toBe(portRest);
  const drawsPort = (await liveStats(page))?.drawCount ?? -1;
  await page.clock.runFor(320);
  expect((await liveStats(page))?.drawCount).toBe(drawsPort);
  await page.getByRole("radio", { name: "Landscape" }).click();
  await page.clock.runFor(64);

  // 3. Undo of a playing clip settles immediately to exact rest and stops drawing.
  const tempClip = makeShiftClip("guardian-temp", "temp shift", 90, 1200);
  const added = await page.evaluate(
    (clip) => window.__animatica?.runCommand({ kind: "add-clip", clip }),
    tempClip,
  );
  expect(added).toBe(true);
  await foxRow.click();
  await page.locator(".crow .clip", { hasText: "temp shift" }).click();
  await page.clock.runFor(240);
  expect(await snap(page)).not.toBe(landRest);

  await page.keyboard.press("Control+z");
  await page.clock.runFor(64);
  expect(await snap(page)).toBe(landRest);
  const drawsUndo = (await liveStats(page))?.drawCount ?? -1;
  await page.clock.runFor(320);
  expect((await liveStats(page))?.drawCount).toBe(drawsUndo);

  // 4. seek during an open ease shows exact moment without easing and stops drawing.
  await foxRow.click();
  await rightBtn.click();
  await page.clock.runFor(240);
  await page.keyboard.press("Escape");
  await page.clock.runFor(32);
  expect(await snap(page)).not.toBe(landRest);
  const nowMs = (await liveStats(page))?.clockMs ?? 0;
  await page.evaluate((t) => window.__animatica?.seek(t), nowMs);
  expect(await snap(page)).toBe(landRest);
  const drawsSeek = (await liveStats(page))?.drawCount ?? -1;
  await page.clock.runFor(320);
  expect((await liveStats(page))?.drawCount).toBe(drawsSeek);
});

test("reduced motion never eases; Pause, hidden page, and lost WebGL context pause and resume easing cleanly; seek before forget rebuilds history", async ({
  page,
}) => {
  // Part A: Reduced motion cuts immediately with zero 120 ms ease.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install();
  await mountNoIdleFixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await page.clock.pauseAt(Date.now() + 10_000);
  await page.clock.runFor(64);

  const restShot = await snap(page);
  await page
    .locator(".rail-list button.rail-row", { hasText: "Pip the fox" })
    .first()
    .click();
  await page.locator(".crow .clip", { hasText: "shift right" }).click();
  await page.clock.runFor(240);
  expect(await snap(page)).not.toBe(restShot);

  await page.keyboard.press("Escape");
  await page.clock.runFor(32);
  expect(await snap(page)).toBe(restShot);
  const drawsReduced = (await liveStats(page))?.drawCount ?? -1;
  await page.clock.runFor(320);
  expect((await liveStats(page))?.drawCount).toBe(drawsReduced);

  // Part B: Normal motion — Pause, hidden page, and lost WebGL context mid-ease.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const foxRow = page
    .locator(".rail-list button.rail-row", { hasText: "Pip the fox" })
    .first();
  const rightBtn = page.locator(".crow .clip", { hasText: "shift right" });

  // Pause mid-ease holds still, Resume finishes to exact rest.
  await foxRow.click();
  await rightBtn.click();
  await page.clock.runFor(240);
  await page.keyboard.press("Escape");
  await page.clock.runFor(48);
  const pausedMid = await snap(page);
  expect(pausedMid).not.toBe(restShot);
  await page.getByRole("button", { name: "Pause everything" }).click();
  const drawsWhilePaused = (await liveStats(page))?.drawCount ?? -1;
  await page.clock.runFor(320);
  expect((await liveStats(page))?.drawCount).toBe(drawsWhilePaused);
  expect(await snap(page)).toBe(pausedMid);

  await page.getByRole("button", { name: "Play everything" }).click();
  await page.clock.runFor(128);
  expect(await snap(page)).toBe(restShot);

  // Hidden page mid-ease pauses draws until visible again, then finishes to exact rest.
  await foxRow.click();
  await rightBtn.click();
  await page.clock.runFor(240);
  await page.keyboard.press("Escape");
  await page.clock.runFor(48);
  expect(await snap(page)).not.toBe(restShot);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const drawsHidden = (await liveStats(page))?.drawCount ?? -1;
  await page.clock.runFor(320);
  expect((await liveStats(page))?.drawCount).toBe(drawsHidden);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => false,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.runFor(128);
  expect(await snap(page)).toBe(restShot);

  // Lost WebGL context mid-ease pauses draws until restored, then finishes to exact rest.
  await foxRow.click();
  await rightBtn.click();
  await page.clock.runFor(240);
  await page.keyboard.press("Escape");
  await page.clock.runFor(48);
  expect(await snap(page)).not.toBe(restShot);
  await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>(".stage-canvas canvas");
    c?.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
  });
  const drawsLost = (await liveStats(page))?.drawCount ?? -1;
  await page.clock.runFor(320);
  expect((await liveStats(page))?.drawCount).toBe(drawsLost);
  await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>(".stage-canvas canvas");
    c?.dispatchEvent(new Event("webglcontextrestored"));
  });
  await page.clock.runFor(128);
  expect(await snap(page)).toBe(restShot);
});

test("seeking backward before forget rebuilds idle history to the exact same picture", async ({
  page,
}) => {
  await page.clock.install();
  const bundle = loadSampleBundle();
  // Use a finite (non-looping) idle clip so syncIdlesAt calls player.forget() on cycle rollover.
  const finiteIdle: Clip = {
    kind: "movement",
    id: "guardian-finite-idle",
    name: "idle",
    target: { kind: "element", id: "guardian" },
    length: 600,
    hold: 0,
    easing: "even",
    strength: 1,
    whole: [
      { at: 0, pose: [0, 0, 0, 1, 1] },
      { at: 0.5, pose: [80, 0, 0, 1, 1] },
      { at: 1, pose: [0, 0, 0, 1, 1] },
    ],
    bones: [],
  };
  const motion: MotionDocument = { ...bundle.motion, clips: [finiteIdle] };
  const sha = await motionChecksum(motion);
  const scene: BuiltScene = {
    ...bundle.scene,
    animation: bundle.scene.animation
      ? { ...bundle.scene.animation, motion: sha }
      : undefined,
  };
  await page.route("**/scene-store", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        scene,
        motion,
        motionChecksum: sha,
        revision: "rev-1",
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
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: bytes,
    });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await page.clock.pauseAt(Date.now() + 10_000);
  await page.getByRole("button", { name: "Pause everything" }).click();
  await page.evaluate(() => window.__animatica?.seek(300));
  const at300Before = await snap(page);
  await page.evaluate(() => window.__animatica?.seek(0));
  expect(await snap(page)).not.toBe(at300Before);

  // Resume and let multiple 600 ms cycles roll over so player.forget() runs past 1200 ms.
  await page.getByRole("button", { name: "Play everything" }).click();
  await page.clock.runFor(1500);
  await page.getByRole("button", { name: "Pause everything" }).click();

  // Seek backward before what forget() kept -> must rebuild history and match at300Before!
  await page.evaluate(() => window.__animatica?.seek(300));
  expect(await snap(page)).toBe(at300Before);
});

test("review-3 A.1 & A.2: replacing with short clip, Undo mid-blend, seek after finished ease, and 30 back-to-back clips leave exact rest mesh, <=2 plays, and zero frames", async ({
  page,
}) => {
  await page.clock.install();
  const bundle = loadSampleBundle();
  const clipA = makeShiftClip("guardian-a", "clip A", 100, 1200);
  const clipB = makeShiftClip("guardian-b", "clip B", 0, 100);
  const fxSpark: Clip = {
    kind: "effect",
    id: "fx-spark",
    name: "fx spark",
    length: 40,
    place: { kind: "element", id: "guardian" },
    recipe: {
      kind: "particles",
      emission: { kind: "burst", count: 2 },
      life: [20, 40],
      speed: [10, 20],
      angle: [0, 6.28],
      spread: [4, 4],
      drag: 0,
      gravity: 0,
      spin: [0, 0],
      size: [[0, 4]],
      opacity: [
        [0, 1],
        [1, 0],
      ],
      color: [[0, 0xffffff]],
      sprite: { kind: "picture", pictureId: "guardian-1" },
    },
  };
  const seqPulse: Clip = {
    kind: "sequence",
    id: "seq-pulse",
    name: "seq pulse",
    length: 40,
    markers: [],
    blocks: [
      { id: "bm", clipId: "guardian-b", start: 0, length: 40 },
      { id: "bf", clipId: "fx-spark", start: 0, length: 40 },
    ],
  };
  const motion: MotionDocument = {
    ...bundle.motion,
    clips: [clipA, clipB, fxSpark, seqPulse],
  };
  const sha = await motionChecksum(motion);
  let savedMotion: MotionDocument | undefined = structuredClone(motion);
  let savedScene: BuiltScene = {
    ...bundle.scene,
    animation: bundle.scene.animation
      ? { ...bundle.scene.animation, motion: sha }
      : undefined,
  };
  let savedChecksum: string | undefined = sha;
  let rev = 1;
  const putSchema = z.object({ motion: z.unknown().optional() });
  await page.route("**/scene-store", async (route) => {
    if (route.request().method() === "PUT") {
      const parsed = putSchema.parse(route.request().postDataJSON());
      savedMotion =
        parsed.motion !== undefined ? readMotion(parsed.motion) : undefined;
      savedChecksum = savedMotion
        ? await motionChecksum(savedMotion)
        : undefined;
      if (savedScene.animation && savedChecksum) {
        savedScene = {
          ...savedScene,
          animation: { ...savedScene.animation, motion: savedChecksum },
        };
      }
      rev += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          revision: `rev-${rev.toString()}`,
          ...(savedChecksum !== undefined
            ? { motionChecksum: savedChecksum }
            : {}),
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
        revision: `rev-${rev.toString()}`,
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
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: bytes,
    });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await page.clock.pauseAt(Date.now() + 10_000);
  await page.clock.runFor(64);

  const restShot = await snap(page);
  const restX = (await liveStats(page))?.elementMeshX["guardian"]?.x;
  expect(restX).not.toBeNull();
  expect(restX).toBeDefined();
  const foxRow = page
    .locator(".rail-list button.rail-row", { hasText: "Pip the fox" })
    .first();
  const sceneRow = page
    .locator(".rail-list button.rail-row", { hasText: "Scene" })
    .first();
  const btnA = page.locator(".crow .clip", { hasText: "clip A" });
  const btnB = page.locator(".crow .clip", { hasText: "clip B" });

  // 1a. A stands at X=100, B (100 ms) replaces A at 400 ms -> at 500 ms (natural end of B),
  // guardian must be at exact rest mesh X (not frozen at +16.667 / +6.667) with 0 more frames.
  await foxRow.click();
  await btnA.click();
  await page.clock.runFor(400);
  const atAX = (await liveStats(page))?.elementMeshX["guardian"]?.x ?? 0;
  expect(Math.abs(atAX - (restX ?? 0))).toBeGreaterThan(50);
  await page.locator(".panel-back").click();
  await btnB.click();
  await page.clock.runFor(112);
  const afterB = await liveStats(page);
  expect(afterB?.elementMeshX["guardian"]?.x).toBeCloseTo(restX ?? 0, 4);
  expect(await snap(page)).toBe(restShot);
  // Still open in the 0.5 s pause gap: scene stands still, so zero draws occur over 320 ms.
  const drawsDuringPause = afterB?.drawCount ?? -1;
  await page.clock.runFor(320);
  expect((await liveStats(page))?.drawCount).toBe(drawsDuringPause);
  await page.locator(".panel-back").click();
  const draws1a = (await liveStats(page))?.drawCount ?? -1;
  await page.clock.runFor(320);
  expect((await liveStats(page))?.drawCount).toBe(draws1a);

  // 1b. A stands at X=100, temp B replaces A at 400 ms, Undo removes B at 425 ms ->
  // guardian must settle immediately to exact rest mesh X (not freeze at +79.167) with 0 more frames.
  const tempB = makeShiftClip("guardian-temp-b", "temp B", 0, 200);
  const added = await page.evaluate(
    (clip) => window.__animatica?.runCommand({ kind: "add-clip", clip }),
    tempB,
  );
  expect(added).toBe(true);
  await btnA.click();
  await page.clock.runFor(400);
  await page.locator(".panel-back").click();
  await page.locator(".crow .clip", { hasText: "temp B" }).click();
  await page.clock.runFor(32);
  await page.keyboard.press("Control+z");
  await page.clock.runFor(32);
  const afterUndo = await liveStats(page);
  expect(afterUndo?.elementMeshX["guardian"]?.x).toBeCloseTo(restX ?? 0, 4);
  expect(afterUndo?.rafScheduled).toBe(false);
  expect(await snap(page)).toBe(restShot);
  const draws1b = afterUndo?.drawCount ?? -1;
  await page.clock.runFor(320);
  expect((await liveStats(page))?.drawCount).toBe(draws1b);

  // 2a. A stopped at 400 ms, eases to rest at 520 ms, then seek backward to 460 ms ->
  // finished ease must NOT come back at +50; guardian stays at rest mesh X with 0 more frames.
  await foxRow.click();
  await btnA.click();
  await page.clock.runFor(400);
  const stopClock = (await liveStats(page))?.clockMs ?? 0;
  await page.keyboard.press("Escape");
  await page.clock.runFor(144);
  const atRest2a = await liveStats(page);
  expect(atRest2a?.elementMeshX["guardian"]?.x).toBeCloseTo(restX ?? 0, 4);
  await page.evaluate((t) => window.__animatica?.seek(t), stopClock + 60);
  const afterSeek2a = await liveStats(page);
  expect(afterSeek2a?.elementMeshX["guardian"]?.x).toBeCloseTo(restX ?? 0, 4);
  expect(afterSeek2a?.rafScheduled).toBe(false);
  expect(await snap(page)).toBe(restShot);
  const draws2a = afterSeek2a?.drawCount ?? -1;
  await page.clock.runFor(320);
  expect((await liveStats(page))?.drawCount).toBe(draws2a);

  // 2b. Without an idle, 30 natural sequence cycles leave at most 2 plays in the player
  // (measured via real Pixi front layer children for a movement+effect sequence), and leaving eases to rest.
  await sceneRow.click();
  const btnPulse = page.locator(".crow .clip", { hasText: "seq pulse" });
  await expect(btnPulse).toBeVisible();
  await btnPulse.click();
  for (let i = 0; i < RETAINED_PLAY_ROUNDS; i += 1) {
    await page.clock.fastForward(24);
    await page.clock.fastForward(516);
  }
  await page.evaluate(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  await page.clock.fastForward(144);
  const afterRounds = await liveStats(page);
  expect(afterRounds?.frontChildren).toBeLessThanOrEqual(2);
  expect(afterRounds?.elementMeshX["guardian"]?.x).toBeCloseTo(restX ?? 0, 4);
  expect(afterRounds?.rafScheduled).toBe(false);
});

test("30 stopped clips without an idle ease to rest and leave at most two plays", async ({
  page,
}) => {
  await page.clock.install();
  const clipA = makeShiftClip("guardian-a", "clip A", 100, 1200);
  const fxSparkLong: Clip = {
    kind: "effect",
    id: "fx-spark-long",
    name: "fx spark long",
    length: 1200,
    place: { kind: "element", id: "guardian" },
    recipe: {
      kind: "particles",
      emission: { kind: "burst", count: 2 },
      life: [20, 40],
      speed: [10, 20],
      angle: [0, 6.28],
      spread: [4, 4],
      drag: 0,
      gravity: 0,
      spin: [0, 0],
      size: [[0, 4]],
      opacity: [
        [0, 1],
        [1, 0],
      ],
      color: [[0, 0xffffff]],
      sprite: { kind: "picture", pictureId: "guardian-1" },
    },
  };
  const seqStop: Clip = {
    kind: "sequence",
    id: "seq-stop",
    name: "seq stop",
    length: 1200,
    markers: [],
    blocks: [
      { id: "bsm", clipId: "guardian-a", start: 0, length: 1200 },
      { id: "bsf", clipId: "fx-spark-long", start: 0, length: 1200 },
    ],
  };
  await mountCustomMotionFixture(page, [clipA, fxSparkLong, seqStop]);

  const restX = (await liveStats(page))?.elementMeshX["guardian"]?.x;
  expect(restX).not.toBeNull();
  expect(restX).toBeDefined();

  const sceneRow = page
    .locator(".rail-list button.rail-row", { hasText: "Scene" })
    .first();
  const btnStop = page.locator(".crow .clip", { hasText: "seq stop" });

  for (let i = 0; i < RETAINED_PLAY_ROUNDS; i += 1) {
    await sceneRow.dispatchEvent("click");
    await btnStop.dispatchEvent("click");
    await page.clock.fastForward(16);
    await page.clock.fastForward(24);
    if (i === 0) {
      const playingStats = await liveStats(page);
      expect(playingStats?.frontChildren ?? 0).toBeGreaterThanOrEqual(1);
      expect(
        Math.abs(
          (playingStats?.elementMeshX["guardian"]?.x ?? 0) - (restX ?? 0),
        ),
      ).toBeGreaterThan(50);
    }
    await page.evaluate(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    await page.clock.fastForward(70);
    await page.clock.fastForward(70);
  }
  const afterStopped = await liveStats(page);
  expect(afterStopped?.frontChildren).toBeLessThanOrEqual(2);
  expect(afterStopped?.elementMeshX["guardian"]?.x).toBeCloseTo(restX ?? 0, 4);
  expect(afterStopped?.rafScheduled).toBe(false);
});

async function mountCustomMotionFixture(page: Page, clips: readonly Clip[]) {
  const bundle = loadSampleBundle();
  const motion: MotionDocument = { ...bundle.motion, clips: [...clips] };
  const sha = await motionChecksum(motion);
  const scene: BuiltScene = {
    ...bundle.scene,
    animation: bundle.scene.animation
      ? { ...bundle.scene.animation, motion: sha }
      : undefined,
  };
  await page.route("**/scene-store", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        scene,
        motion,
        motionChecksum: sha,
        revision: "rev-1",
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
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: bytes,
    });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await page.clock.pauseAt(Date.now() + 10_000);
  await page.clock.runFor(64);
  await page.clock.fastForward(16);
}

test("natural end over an idle cuts back to the idle at 600 and 660 ms and on seek to 660", async ({
  page,
}) => {
  await page.clock.install();
  const idleClip = makeShiftClip("guardian-idle", "idle", -20, 1000, true);
  const soloClip = makeShiftClip("guardian-solo", "solo", 100, 400);
  await mountCustomMotionFixture(page, [idleClip, soloClip]);

  const idleX = (await liveStats(page))?.elementMeshX["guardian"]?.x;
  expect(idleX).not.toBeNull();
  expect(idleX).toBeDefined();

  // Start solo (200..600 ms) at exact clockMs = 200 over idle (-20).
  await page.evaluate(() => window.__animatica?.seek(200));
  await page
    .locator(".rail-list button.rail-row", { hasText: "Pip the fox" })
    .first()
    .click();
  await page.locator(".crow .clip", { hasText: "solo" }).click();

  // 599 ms: solo is still active at X = +100 (+120 above idle X = -20).
  await page.clock.fastForward(100);
  await page.clock.fastForward(100);
  await page.clock.fastForward(100);
  await page.clock.fastForward(99);
  const at599 = await liveStats(page);
  expect(at599?.clockMs).toBe(599);
  expect((at599?.elementMeshX["guardian"]?.x ?? 0) - (idleX ?? 0)).toBeCloseTo(
    120,
    2,
  );

  // 600 ms: natural end must cut immediately back to the idle (-20), not stay at +100.
  await page.evaluate(() => window.__animatica?.seek(600));
  const at600 = await liveStats(page);
  expect(at600?.clockMs).toBe(600);
  expect(at600?.elementMeshX["guardian"]?.x).toBeCloseTo(idleX ?? 0, 4);

  // 660 ms: must stay at the idle (-20), not mid-blend at +40.
  await page.clock.fastForward(60);
  const at660 = await liveStats(page);
  expect(at660?.clockMs).toBe(660);
  expect(at660?.elementMeshX["guardian"]?.x).toBeCloseTo(idleX ?? 0, 4);

  // Seek back to 660 ms after 720 ms: still at the idle (-20).
  await page.clock.fastForward(80);
  await page.evaluate(() => window.__animatica?.seek(660));
  const atSeek660 = await liveStats(page);
  expect(atSeek660?.clockMs).toBe(660);
  expect(atSeek660?.elementMeshX["guardian"]?.x).toBeCloseTo(idleX ?? 0, 4);
});

test("30 clips of 100 ms ending over an idle leave at most two plays", async ({
  page,
}) => {
  await page.clock.install();
  const makeSpark = (id: string, name: string, length: number): Clip => ({
    kind: "effect",
    id,
    name,
    length,
    place: { kind: "element", id: "guardian" },
    recipe: {
      kind: "particles",
      emission: { kind: "burst", count: 2 },
      life: [20, 40],
      speed: [10, 20],
      angle: [0, 6.28],
      spread: [4, 4],
      drag: 0,
      gravity: 0,
      spin: [0, 0],
      size: [[0, 4]],
      opacity: [
        [0, 1],
        [1, 0],
      ],
      color: [[0, 0xffffff]],
      sprite: { kind: "picture", pictureId: "guardian-1" },
    },
  });
  const idleMove = makeShiftClip(
    "guardian-idle-move",
    "idle move",
    -20,
    100_000,
  );
  const shortMove = makeShiftClip("guardian-short", "short move", 100, 100);
  const fxIdle = makeSpark("fx-idle", "fx idle", 100_000);
  const fxShort = makeSpark("fx-short", "fx short", 100);
  const idleSeq: Clip = {
    kind: "sequence",
    id: "seq-idle",
    name: "idle",
    length: 100_000,
    markers: [],
    blocks: [
      { id: "bi-m", clipId: "guardian-idle-move", start: 0, length: 100_000 },
      { id: "bi-f", clipId: "fx-idle", start: 0, length: 100_000 },
    ],
  };
  const seqShort: Clip = {
    kind: "sequence",
    id: "seq-short",
    name: "seq short",
    length: 100,
    markers: [],
    blocks: [
      { id: "bs-m", clipId: "guardian-short", start: 0, length: 100 },
      { id: "bs-f", clipId: "fx-short", start: 0, length: 100 },
    ],
  };
  await mountCustomMotionFixture(page, [
    idleMove,
    shortMove,
    fxIdle,
    fxShort,
    idleSeq,
    seqShort,
  ]);

  const idleX = (await liveStats(page))?.elementMeshX["guardian"]?.x;
  expect(idleX).not.toBeNull();
  expect(idleX).toBeDefined();

  await page
    .locator(".rail-list button.rail-row", { hasText: "Scene" })
    .first()
    .click();
  const btnShort = page.locator(".crow .clip", { hasText: "seq short" });
  await expect(btnShort).toBeVisible();
  await btnShort.click();

  for (let i = 0; i < RETAINED_PLAY_ROUNDS; i += 1) {
    await page.clock.fastForward(50);
    await page.clock.fastForward(550);
  }
  // Sample during the 500 ms pause after the 30th cycle: at most 2 retained plays and guardian back at idleX
  await page.clock.fastForward(120);
  const afterRounds = await liveStats(page);
  expect(afterRounds?.frontChildren).toBeLessThanOrEqual(2);
  expect(afterRounds?.elementMeshX["guardian"]?.x).toBeCloseTo(idleX ?? 0, 4);
});

test("sequence natural end over an idle cuts back to the idle at 199, 200 and 260 ms", async ({
  page,
}) => {
  await page.clock.install();
  const idleClip = makeShiftClip("guardian-idle", "idle", -20, 1000, true);
  const blockClip = makeShiftClip("guardian-block", "block", 90, 200);
  const seqClip: Clip = {
    kind: "sequence",
    id: "seq-cut",
    name: "seq cut",
    length: 200,
    markers: [],
    blocks: [{ id: "b1", clipId: "guardian-block", start: 0, length: 200 }],
  };
  await mountCustomMotionFixture(page, [idleClip, blockClip, seqClip]);

  const idleX = (await liveStats(page))?.elementMeshX["guardian"]?.x;
  expect(idleX).not.toBeNull();
  expect(idleX).toBeDefined();

  // Start the 200 ms sequence at clockMs = 100 (after idle started at 0), then check elapsed 199, 200, 260 ms.
  await page.evaluate(() => window.__animatica?.seek(100));
  await page
    .locator(".rail-list button.rail-row", { hasText: "Scene" })
    .first()
    .click();
  await page.locator(".crow .clip", { hasText: "seq cut" }).click();
  await expect(page.locator(".seq-strip")).toBeVisible();

  // Elapsed 199 ms (clockMs = 299): sequence block is still active at +90 (+110 above idle -20).
  await page.clock.fastForward(100);
  await page.clock.fastForward(99);
  const at199 = await liveStats(page);
  expect(at199?.clockMs).toBe(299);
  expect((at199?.elementMeshX["guardian"]?.x ?? 0) - (idleX ?? 0)).toBeCloseTo(
    110,
    2,
  );

  // Elapsed 200 ms via natural forward rAF (start fresh at 100 -> 200 -> 280 -> 300 -> 360):
  // natural end of sequence must cut immediately to idle (-20), not blend (90, 35, -20).
  await page.clock.fastForward(61);
  const at260 = await liveStats(page);
  expect(at260?.clockMs).toBe(360);
  expect(at260?.elementMeshX["guardian"]?.x).toBeCloseTo(idleX ?? 0, 4);

  // Also test exact elapsed 200 ms and 260 ms on natural forward rAF (100 -> 200 -> 280 -> 300 -> 360):
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.evaluate(() => window.__animatica?.seek(100));
  await page.locator(".crow .clip", { hasText: "seq cut" }).click();
  await expect(page.locator(".seq-strip")).toBeVisible();
  await page.clock.fastForward(100);
  await page.clock.fastForward(80);
  await page.clock.fastForward(20);
  const at200Fwd = await liveStats(page);
  expect(at200Fwd?.clockMs).toBe(300);
  expect(at200Fwd?.elementMeshX["guardian"]?.x).toBeCloseTo(idleX ?? 0, 4);

  await page.clock.fastForward(60);
  const at260Fwd = await liveStats(page);
  expect(at260Fwd?.clockMs).toBe(360);
  expect(at260Fwd?.elementMeshX["guardian"]?.x).toBeCloseTo(idleX ?? 0, 4);
});

test("opening an effect during an element exit keeps its ease-to-rest running without cutting", async ({
  page,
}) => {
  await page.clock.install();
  const bundle = loadSampleBundle();
  const shiftRight = makeShiftClip("guardian-right", "shift right", 90, 1200);
  const sheen = bundle.motion.clips.find(
    (c) => c.kind === "effect" && c.recipe.kind === "sheen",
  );
  expect(sheen).toBeDefined();
  if (!sheen) return;
  await mountCustomMotionFixture(page, [shiftRight, sheen]);

  const foxRow = page
    .locator(".rail-list button.rail-row", { hasText: "Pip the fox" })
    .first();
  const sceneRow = page
    .locator(".rail-list button.rail-row", { hasText: "The scene" })
    .first();

  await foxRow.click();
  await page.locator(".crow .clip", { hasText: "shift right" }).click();
  await page.clock.runFor(192);
  const atShift = (await liveStats(page))?.elementMeshX["guardian"]?.x ?? 0;
  expect(atShift).toBeGreaterThan(80);

  // Leave via Back, advance 16 ms (~+78 px mid-ease), then open sheen without advancing clock.
  await page.locator(".panel-back").click();
  await page.clock.fastForward(16);
  const beforeEffectX =
    (await liveStats(page))?.elementMeshX["guardian"]?.x ?? 0;
  expect(beforeEffectX).toBeGreaterThan(65);
  expect(beforeEffectX).toBeLessThan(atShift);

  await sceneRow.click();
  await page.locator(".crow .clip", { hasText: sheen.name }).click();
  await expect(page.locator(".fx-panel")).toBeVisible();

  // Opening the effect must NOT cut guardian to rest (0) at the same timestamp.
  const atSameTimestampX =
    (await liveStats(page))?.elementMeshX["guardian"]?.x ?? 0;
  expect(atSameTimestampX).toBeCloseTo(beforeEffectX, 1);

  // Next frame continues easing smoothly toward rest.
  await page.clock.fastForward(16);
  const nextFrameX = (await liveStats(page))?.elementMeshX["guardian"]?.x ?? 0;
  expect(nextFrameX).toBeGreaterThan(45);
  expect(nextFrameX).toBeLessThan(atSameTimestampX);
});
