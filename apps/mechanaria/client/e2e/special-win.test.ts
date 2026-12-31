import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { createServer as vite } from "vite";
import { copyGame, session, shortStops } from "./game-folder.ts";
import { createServer, freePort } from "./server.ts";
import { listenToSpeakers, soundsInOrder } from "./speakers.ts";
import { drawLess, holdTime, startRound } from "./time.ts";

const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);

let workerViteCache: string;
let temp: string;
let serverPort: string;
let server: ReturnType<typeof createServer>;

test.beforeAll(async ({ browserName }, info) => {
  void browserName;
  workerViteCache = await mkdtemp(
    join(tmpdir(), `mechanaria-5d-vite-w${info.workerIndex}-`),
  );
});

test.afterAll(async () => {
  if (workerViteCache) {
    await rm(workerViteCache, { recursive: true, force: true });
  }
});

test.beforeEach(async () => {
  serverPort = await freePort();
  server = createServer(serverPort);
  temp = await mkdtemp(join(tmpdir(), "mechanaria-5d-"));
});

test.afterEach(async () => {
  await server.end();
  await rm(temp, { recursive: true, force: true });
});

async function startClient(folder: string) {
  const previous = process.env.MECHANARIA_GAME;
  const previousPort = process.env.MECHANARIA_SERVER_PORT;
  process.env.MECHANARIA_GAME = folder;
  process.env.MECHANARIA_SERVER_PORT = serverPort;
  try {
    const dev = await vite({
      configFile,
      cacheDir: workerViteCache,
      server: { port: 0, watch: null, hmr: false },
    });
    await dev.listen(0);
    const address = dev.resolvedUrls?.local[0];
    if (!address) throw new Error("The client did not start.");
    return { dev, address };
  } finally {
    if (previous === undefined) delete process.env.MECHANARIA_GAME;
    else process.env.MECHANARIA_GAME = previous;
    if (previousPort === undefined) delete process.env.MECHANARIA_SERVER_PORT;
    else process.env.MECHANARIA_SERVER_PORT = previousPort;
  }
}

async function sampleCornerRgb(page: Page) {
  const shot = await page.locator("canvas").screenshot();
  const {
    data,
    info: { width, channels },
  } = await sharp(shot).raw().toBuffer({ resolveWithObject: true });
  // Top-left background pixel (8, 8) lies on the bare game-background in both layouts.
  const idx = (8 * width + 8) * channels;
  return [data[idx]!, data[idx + 1]!, data[idx + 2]!] as const;
}

async function countPlatePixels(page: Page) {
  const shot = await page.locator("canvas").screenshot();
  const {
    data,
    info: { channels },
  } = await sharp(shot).raw().toBuffer({ resolveWithObject: true });
  let pixels = 0;
  for (let i = 0; i < data.length; i += channels) {
    if (data[i] === 42 && data[i + 1] === 25 && data[i + 2] === 62) pixels++;
  }
  return pixels;
}

const rgbDist = (
  a: readonly [number, number, number],
  b: readonly [number, number, number],
) =>
  Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));

async function advanceUntilSound(page: Page, sound: string, count: number) {
  const countOf = async () =>
    (await soundsInOrder(page)).filter((id) => id === sound).length;
  for (let i = 0; i < 200 && (await countOf()) < count; i++) {
    await page.clock.runFor(50);
  }
  expect(await countOf(), sound).toBe(count);
}

for (const layout of ["landscape", "portrait"] as const) {
  const size =
    layout === "landscape"
      ? { width: 800, height: 450 }
      : { width: 390, height: 680 };

  test(`special win eases in and out softly and keeps going behind an immediate spin in ${layout}`, async ({
    page,
  }) => {
    const folder = await copyGame(temp, "sample-six");
    await shortStops(folder);
    const { dev, address } = await startClient(folder);
    try {
      await server.start({
        game: folder,
        rounds: "feature,loss,feature,loss",
      });
      await page.setViewportSize(size);
      await page.clock.install();
      await listenToSpeakers(page);
      const ready = session(page);
      await page.goto(address);
      await ready;
      const up = page.getByRole("button", { name: "Raise the bet" });
      await expect(up).toBeEnabled();
      await holdTime(page);

      const normalBg = await sampleCornerRgb(page);
      expect(await countPlatePixels(page)).toBe(0);

      // Start special win and advance until the special-win announcement begins.
      await startRound(page);
      await advanceUntilSound(page, "620 ms", 1);

      // Mid way-in (~200 ms): background has moved away from normal, sign still fading in.
      await page.clock.runFor(200);
      const midInBg = await sampleCornerRgb(page);
      expect(rgbDist(midInBg, normalBg)).toBeGreaterThan(5);

      // After 600 ms way-in: second look is settled and full sign is shown.
      await page.clock.runFor(450);
      const secondBg = await sampleCornerRgb(page);
      expect(rgbDist(secondBg, normalBg)).toBeGreaterThan(20);
      expect(rgbDist(midInBg, secondBg)).toBeGreaterThan(5);
      expect(await countPlatePixels(page)).toBeGreaterThan(800);

      // Advance through boxes and 2500 ms hold until round completes (idle).
      await drawLess(page);
      for (let i = 0; i < 80; i++) {
        if (await up.isEnabled()) break;
        await page.clock.runFor(50);
      }
      await expect(up).toBeEnabled();

      // Way-out is running right after idle: at 200 ms background is between second and normal.
      await page.clock.runFor(200);
      const beforeImmediateSpin = await sampleCornerRgb(page);
      expect(rgbDist(beforeImmediateSpin, normalBg)).toBeGreaterThan(3);

      // Start a new spin immediately during way-out: scene does not snap to normal or second!
      await startRound(page);
      const rightAfterSpin = await sampleCornerRgb(page);
      expect(rgbDist(rightAfterSpin, normalBg)).toBeGreaterThan(3);
      expect(rgbDist(rightAfterSpin, secondBg)).toBeGreaterThan(3);

      // Skipping that spin ends cleanly in the normal look with no sign left.
      await page.keyboard.press("Space");
      await expect(up).toBeEnabled();
      expect(
        rgbDist(await sampleCornerRgb(page), normalBg),
      ).toBeLessThanOrEqual(2);
      expect(await countPlatePixels(page)).toBe(0);
    } finally {
      await dev.close();
    }
  });
}

test("skip at 300 ms of way-in leaves a following loss untouched, and two special wins in a row work cleanly", async ({
  page,
}) => {
  const folder = await copyGame(temp, "sample-six");
  await shortStops(folder);
  const { dev, address } = await startClient(folder);
  try {
    await server.start({
      game: folder,
      rounds: "feature,loss,feature,feature",
    });
    await page.setViewportSize({ width: 800, height: 450 });
    await page.clock.install();
    await listenToSpeakers(page);
    const ready = session(page);
    await page.goto(address);
    await ready;
    const up = page.getByRole("button", { name: "Raise the bet" });
    await expect(up).toBeEnabled();
    await holdTime(page);
    const normalBg = await sampleCornerRgb(page);

    // 1. Skip at ~300 ms of way-in (assert transition is running first!).
    await startRound(page);
    await advanceUntilSound(page, "620 ms", 1);
    await page.clock.runFor(300);
    const midBg = await sampleCornerRgb(page);
    expect(rgbDist(midBg, normalBg)).toBeGreaterThan(8);
    expect(await up.isEnabled()).toBe(false);

    await page.keyboard.press("Space");
    await expect(up).toBeEnabled();
    expect(rgbDist(await sampleCornerRgb(page), normalBg)).toBeLessThanOrEqual(
      2,
    );
    expect(await countPlatePixels(page)).toBe(0);

    // 2. Following loss round stays in normal look with no sign.
    await drawLess(page);
    await startRound(page);
    for (let i = 0; i < 80; i++) {
      if (await up.isEnabled()) break;
      await page.clock.runFor(50);
    }
    await expect(up).toBeEnabled();
    expect(rgbDist(await sampleCornerRgb(page), normalBg)).toBeLessThanOrEqual(
      2,
    );
    expect(await countPlatePixels(page)).toBe(0);

    // 3. Two special wins in a row, starting the second spin immediately at idle.
    for (const expectedSound of [2, 3]) {
      await startRound(page);
      await advanceUntilSound(page, "620 ms", expectedSound);
      await page.clock.runFor(650);
      expect(await countPlatePixels(page)).toBeGreaterThan(800);
      for (let i = 0; i < 80; i++) {
        if (await up.isEnabled()) break;
        await page.clock.runFor(50);
      }
      await expect(up).toBeEnabled();
    }
    await page.clock.runFor(650);
    expect(rgbDist(await sampleCornerRgb(page), normalBg)).toBeLessThanOrEqual(
      2,
    );
    expect(await countPlatePixels(page)).toBe(0);
  } finally {
    await dev.close();
  }
});

test("jump and reload at 300 ms of way-in and way-out snap cleanly, and reduced motion keeps transitions", async ({
  page,
}) => {
  const folder = await copyGame(temp, "sample-six");
  await shortStops(folder);
  const { dev, address } = await startClient(folder);
  try {
    await server.start({
      game: folder,
      rounds: "feature,feature,feature",
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 800, height: 450 });
    await page.clock.install();
    await listenToSpeakers(page);
    await page.route(/\/src\/open-game\.ts(?:\?|$)/, async (route) => {
      const response = await route.fetch();
      const source = await response.text();
      const listener = "input.running.listen(";
      expect(source).toContain(listener);
      await route.fulfill({
        response,
        body: source.replace(
          listener,
          "window.jumpInRound = (step) => engine.jumpTo(step); " + listener,
        ),
      });
    });
    const ready = session(page);
    await page.goto(address);
    await ready;
    const up = page.getByRole("button", { name: "Raise the bet" });
    await expect(up).toBeEnabled();
    await holdTime(page);
    const normalBg = await sampleCornerRgb(page);

    // 1. Reduced motion still eases look in over 600 ms; jump at 300 ms snaps cleanly.
    await startRound(page);
    await advanceUntilSound(page, "620 ms", 1);
    await page.clock.runFor(250);
    const midInBg = await sampleCornerRgb(page);
    expect(rgbDist(midInBg, normalBg)).toBeGreaterThan(5);
    await page.evaluate(() => {
      const jump = Reflect.get(window, "jumpInRound") as (step: number) => void;
      jump(9);
    });
    const snappedSecondBg = await sampleCornerRgb(page);
    expect(rgbDist(snappedSecondBg, midInBg)).toBeGreaterThan(5);
    expect(await countPlatePixels(page)).toBe(0);
    await page.keyboard.press("Space");
    await expect(up).toBeEnabled();
    expect(rgbDist(await sampleCornerRgb(page), normalBg)).toBeLessThanOrEqual(
      2,
    );

    // 2. Reload at 300 ms of way-out settles cleanly in normal look.
    await drawLess(page);
    await startRound(page);
    await advanceUntilSound(page, "620 ms", 2);
    for (let i = 0; i < 90; i++) {
      if (await up.isEnabled()) break;
      await page.clock.runFor(50);
    }
    await expect(up).toBeEnabled();
    await page.clock.runFor(250);
    const midOutBg = await sampleCornerRgb(page);
    expect(rgbDist(midOutBg, normalBg)).toBeGreaterThan(3);

    const reloaded = session(page);
    await page.reload();
    await reloaded;
    await expect(up).toBeEnabled();
    expect(rgbDist(await sampleCornerRgb(page), normalBg)).toBeLessThanOrEqual(
      2,
    );
    expect(await countPlatePixels(page)).toBe(0);
  } finally {
    await dev.close();
  }
});
