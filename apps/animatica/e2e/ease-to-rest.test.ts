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
  await page.clock.pauseAt(Date.now() + 1000);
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
  // Stop repeating clip in Solo, then leave Solo immediately while easing.
  await loopBtn.click();
  await soloBtn.click();
  await page.clock.runFor(48);
  expect(await snap(page)).not.toBe(restShot);
  await page.clock.runFor(96);
  expect(await snap(page)).toBe(restShot);
  const drawsAfterSolo = (await liveStats(page))?.drawCount ?? -1;
  await page.clock.runFor(320);
  expect((await liveStats(page))?.drawCount).toBe(drawsAfterSolo);

  // 4. Natural end stays a cut (no extra 120 ms easing or draws).
  await holdBtn.click();
  await page.clock.runFor(240);
  expect(await snap(page)).not.toBe(restShot);
  // Advance just past 400 ms duration (240 + 176 = 416 ms, well under 400 + 120 ms).
  await page.clock.runFor(176);
  expect(await snap(page)).toBe(restShot);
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
  await page.clock.pauseAt(Date.now() + 1000);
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
  await page.clock.pauseAt(Date.now() + 1000);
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
  await page.clock.pauseAt(Date.now() + 1000);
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
