import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { verifyArchive } from "@emotiona/consumer";
import { expect, test, type Page } from "@playwright/test";
import { BuiltScene, transformPoint } from "@slotbench/scene";
import {
  motionChecksum,
  motionFileName,
  type MotionDocument,
} from "mechanaria-engine-frontend/motion";
import { fitScene, readScene } from "mechanaria-engine-frontend/scene";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkRecordedRound } from "mechanaria-engine-core/wire";
import sharp from "sharp";
import { createServer as vite, preview } from "vite";
import { boxesLook, copyGame, session, shortStops } from "./game-folder.ts";
import {
  compareRestPicture,
  cutPicture,
  measureReelPicture,
  tileReels,
} from "./made-edge.test-support.ts";
import { makeLossFrom, scaleRound } from "../src/scale-round.ts";
import { createServer, freePort } from "./server.ts";
import { listenToSpeakers, soundsInOrder } from "./speakers.ts";
import { drawLess, holdTime, settleClock, startRound } from "./time.ts";

const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);
let workerViteCache: string;
let temp: string;
let serverPort: string;
let server: ReturnType<typeof createServer>;
const copy = (source?: string) => copyGame(temp, source);

async function alignBreathing(page: Page) {
  // Snap at the start of a picture: otherwise the breathing can be one picture off between two captures.
  const late = await page.evaluate(() => performance.now() % 16);
  if (late > 0) await page.clock.runFor(Math.ceil(16 - late));
  await page.evaluate(() => (Reflect.get(window, "snapStage") as () => void)());
  await page.clock.runFor(16);
}

test.beforeAll(async ({ browserName }, info) => {
  void browserName;
  workerViteCache = await mkdtemp(
    join(tmpdir(), `mechanaria-vite-w${info.workerIndex}-`),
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
  temp = await mkdtemp(join(tmpdir(), "mechanaria ü "));
});

test.afterEach(async () => {
  await server.end();
  await rm(temp, { recursive: true });
});

async function client(folder: string) {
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
    return dev;
  } finally {
    if (previous === undefined) delete process.env.MECHANARIA_GAME;
    else process.env.MECHANARIA_GAME = previous;
    if (previousPort === undefined) delete process.env.MECHANARIA_SERVER_PORT;
    else process.env.MECHANARIA_SERVER_PORT = previousPort;
  }
}

test("a game from another folder waits for its server and plays its own recorded round", async ({
  page,
}) => {
  const folder = await copy();
  const game = join(folder, "game.json");
  const scene = join(folder, "scene/scene.json");
  const json = await readFile(game, "utf8");
  const title = "Another table";
  await writeFile(
    game,
    json
      .replace('"title": "Pocket Lines"', `"title": "${title}"`)
      .replaceAll("pocket-table", "another-table"),
  );
  await writeFile(
    scene,
    (await readFile(scene, "utf8")).replace(
      '"sceneId": "pocket-table"',
      '"sceneId": "another-table"',
    ),
  );
  const dev = await client(folder);
  try {
    const ready = session(page);
    const address = dev.resolvedUrls?.local[0];
    if (!address) throw new Error("The client did not start.");
    await page.setViewportSize({ width: 800, height: 450 });
    await page.goto(address);
    await expect(page).toHaveTitle(title);
    await expect(page.locator("canvas")).toHaveAttribute("aria-label", title);
    await expect(page.getByRole("status")).toContainText("Trying again");
    await server.start({ game: folder, rounds: "win" });
    await ready;
    await expect(page.getByRole("status")).toBeEmpty();
    await page.keyboard.press("Space");
    await expect
      .poll(() => server.closed())
      .toEqual([
        { as: "settled", bet: "100", total: "3000000", balance: "100200" },
      ]);
    await expect(page.getByRole("alert")).toHaveCount(0);
  } finally {
    await dev.close();
  }
});

for (const layout of ["landscape", "portrait"] as const) {
  const size =
    layout === "landscape"
      ? { width: 1200, height: 675 }
      : { width: 480, height: 800 };
  test(`Sample Six shows the original pictures and grid at rest in ${layout}`, async ({
    page,
  }) => {
    const folder = await copy("sample-six");
    const dev = await client(folder);
    try {
      const address = dev.resolvedUrls?.local[0];
      if (!address) throw new Error("The client did not start.");
      await server.start({ game: folder });
      await page.setViewportSize(size);
      const ready = session(page);
      await page.goto(address);
      await ready;
      await expect(
        page.getByRole("button", { name: "Raise the bet" }),
      ).toBeEnabled();
      const { compared, differences } = await compareRestPicture(
        page,
        folder,
        layout,
      );
      expect(compared).toBeGreaterThan(40);
      expect(differences).toEqual([]);
      expect(server.opened()).toBe(0);
    } finally {
      await dev.close();
    }
  });
  for (const tiles of ["cell", "shadow"] as const)
    test(`Sample Six painted edges during the first spin in ${layout} with ${tiles} tiles`, async ({
      page,
    }) => {
      const folder = await copy("sample-six");
      await tileReels(folder, tiles);
      const dev = await client(folder);
      try {
        const address = dev.resolvedUrls?.local[0];
        if (!address) throw new Error("The client did not start.");
        await server.start({ game: folder, rounds: "loss" });
        await page.setViewportSize(size);
        await page.clock.install();
        const ready = session(page);
        await page.goto(address);
        await ready;
        const up = page.getByRole("button", { name: "Raise the bet" });
        await expect(up).toBeEnabled();
        await settleClock(page, { drawLess: true });
        const measure = await measureReelPicture(page, layout);
        const checked = new Set<string>();
        const check = async (step: number) => {
          const { lip, gap, covered, stripe } = await measure();
          expect(covered).toBeGreaterThan(60_000);
          expect(lip, `step ${step}: symbols outside the painted opening`).toBe(
            0,
          );
          expect(gap, `step ${step}: uncovered opening`).toBe(0);
          checked.add(stripe);
        };
        await check(0);
        await startRound(page);
        for (let step = 1; step <= 10; step++) {
          await page.clock.runFor(33);
          await check(step);
        }
        expect(checked.size).toBeGreaterThan(5);
        await page.clock.runFor(16_000);
        await expect(up).toBeEnabled();
        expect(server.closed().map(({ total }) => total)).toEqual(["0"]);
      } finally {
        await dev.close();
      }
    });
}

test.describe("spin captures", () => {
  for (const [game, layout, size, round, film] of [
    ["pocket-lines", "portrait", { width: 480, height: 800 }, "win", true],
    [
      "sample-six",
      "landscape",
      { width: 1200, height: 675 },
      "small-win",
      false,
    ],
    ["sample-six", "portrait", { width: 480, height: 800 }, "small-win", true],
  ] as const) {
    test(`${game} reuses decoded art while spinning in ${layout}`, async ({
      browser,
    }, info) => {
      const folder = await copy(game);
      const dev = await client(folder);
      const context = await browser.newContext({
        viewport: size,
        ...(film && { recordVideo: { dir: info.outputPath(), size } }),
      });
      try {
        const page = await context.newPage();
        const address = dev.resolvedUrls?.local[0];
        if (!address) throw new Error("The client did not start.");
        await page.addInitScript(() => {
          let decodes = 0;
          document.addEventListener("DOMContentLoaded", () => {
            document.documentElement.dataset["decodes"] = String(decodes);
          });
          window.createImageBitmap = new Proxy(
            window.createImageBitmap.bind(window),
            {
              apply(target, receiver, args): Promise<ImageBitmap> {
                document.documentElement.dataset["decodes"] = String(++decodes);
                return Reflect.apply(
                  target,
                  receiver,
                  args,
                ) as Promise<ImageBitmap>;
              },
            },
          );
        });
        await server.start({ game: folder, rounds: round });
        const ready = session(page);
        await page.goto(address);
        await ready;
        const up = page.getByRole("button", { name: "Raise the bet" });
        await expect(up).toBeEnabled();
        const decodes = await page.locator("html").getAttribute("data-decodes");
        expect(Number(decodes)).toBeGreaterThan(0);
        // Record a moment of rest before the spin, and leave the browser clock running.
        if (film) await page.waitForTimeout(400);
        const answer = page.waitForResponse(
          (response) => new URL(response.url()).pathname === "/api/spin",
        );
        await page.keyboard.press("Space");
        await answer;
        await expect(up).toBeDisabled();
        await page.waitForTimeout(225);
        await page
          .locator("canvas")
          .screenshot({ path: info.outputPath(`${game}-${layout}.png`) });
        await expect(up).toBeEnabled();
        await expect
          .poll(() => Number(server.closed()[0]?.total))
          .toBeGreaterThan(0);
        if (film) await page.waitForTimeout(700);
        await expect(page.locator("html")).toHaveAttribute(
          "data-decodes",
          decodes ?? "",
        );
      } finally {
        await context.close();
        await dev.close();
      }
    });
  }
});

test("the browser measurements catch broken frame, mask, spinning tile and resting symbol layers", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const folder = await copy("sample-six");
  const normal = await client(folder);
  const viewport = { width: 1200, height: 675 };
  await page.setViewportSize(viewport);
  await page.clock.install();
  async function open(address: string) {
    const ready = session(page);
    await page.goto(address);
    await ready;
    await expect(
      page.getByRole("button", { name: "Raise the bet" }),
    ).toBeEnabled();
    await settleClock(page, { drawLess: true });
  }
  async function cut(
    file: string,
    x: number,
    y: number,
    width: number,
    height: number,
  ) {
    const body = await cutPicture(
      join(folder, "assets", file),
      { x, y, width, height },
      file === "images/reel-mask.png",
    );
    await page.route("**/game/assets/" + file, (route) =>
      route.fulfill({ contentType: "image/png", body }),
    );
  }
  try {
    const address = normal.resolvedUrls?.local[0];
    if (!address) throw new Error("The client did not start.");
    await server.start({ game: folder });
    await cut("images/pictures/low-2.png", 45, 20, 41, 58);
    await open(address);
    const rest = await compareRestPicture(page, folder, "landscape");
    expect(rest.differences.length).toBeGreaterThan(0);
    expect(new Set(rest.differences.map(({ file }) => file))).toEqual(
      new Set(["low-2"]),
    );
    await page.unroute("**/game/assets/images/pictures/low-2.png");
  } finally {
    await normal.close();
    await server.kill();
  }
  await tileReels(folder, "shadow");
  const tiled = await client(folder);
  try {
    const address = tiled.resolvedUrls?.local[0];
    if (!address) throw new Error("The client did not start.");
    await server.start({ game: folder, rounds: "loss,loss" });
    const measure = await measureReelPicture(page, "landscape");

    const sceneDoc = BuiltScene.parse(
      JSON.parse(await readFile(join(folder, "scene", "scene.json"), "utf8")),
    );
    const framePos =
      sceneDoc.layouts.landscape.placements["reel-frame"]!.position;
    await cut(
      "images/pictures/frame.png",
      Math.round(380 - framePos.x),
      Math.round(107 - framePos.y),
      380,
      18,
    );
    await open(address);
    expect((await measure()).lip).toBeGreaterThan(0);
    await page.unroute("**/game/assets/images/pictures/frame.png");

    await cut("images/reel-mask.png", 385, 170, 20, 20);
    await open(address);
    expect((await measure()).gap).toBeGreaterThan(300);
    await page.unroute("**/game/assets/images/reel-mask.png");

    await cut("images/proof-low-3.png", 45, 44, 22, 22);
    await open(address);
    const up = page.getByRole("button", { name: "Raise the bet" });
    await holdTime(page);
    await startRound(page);
    await page.clock.runFor(16_000);
    await expect(up).toBeEnabled();
    await startRound(page);
    await page.clock.runFor(190);
    expect((await measure()).gap).toBeGreaterThan(100);
  } finally {
    await tiled.close();
  }
});

test.describe("Sample Six rounds", () => {
  let sharedSampleSixRoot: string;
  let sharedSampleSix: string;
  let sharedSampleSixFast: string;

  test.beforeAll(async () => {
    sharedSampleSixRoot = await mkdtemp(join(tmpdir(), "mechanaria-s6-"));
    sharedSampleSix = await copyGame(sharedSampleSixRoot, "sample-six");
    sharedSampleSixFast = await copyGame(
      await mkdtemp(join(sharedSampleSixRoot, "fast-")),
      "sample-six",
    );
    await shortStops(sharedSampleSixFast);
  });

  test.afterAll(async () => {
    if (sharedSampleSixRoot) {
      await rm(sharedSampleSixRoot, { recursive: true, force: true });
    }
  });

  for (const start of [
    { width: 640, height: 360 },
    { width: 1280, height: 720 },
    { width: 390, height: 844 },
    { width: 360, height: 640 },
  ]) {
    // Split 1280 × 720 further because 4× more pixels in software WebGL otherwise approaches the CI timeout.
    const parts =
      start.width === 1280
        ? ([
            "keeps the time of a loss",
            "keeps the time of a small win",
            "plays its feature",
            "skips, reloads, and jumps its feature",
          ] as const)
        : ([
            "keeps the times of other rounds",
            "plays its feature and controls",
          ] as const);
    for (const part of parts)
      test(`Sample Six ${part} at ${start.width} × ${start.height}`, async ({
        page,
      }, info) => {
        // Rounds with a picture at each step take longer where the browser draws in software.
        test.setTimeout(240_000);
        const timingPart =
          part === "keeps the times of other rounds" ||
          part === "keeps the time of a loss" ||
          part === "keeps the time of a small win";
        const folder = timingPart ? sharedSampleSix : sharedSampleSixFast;
        const dev = await client(folder);
        const tall = { width: 390, height: 844 };
        const wide = { width: 640, height: 360 };
        const portrait = start.height > start.width;
        const needsJump =
          part === "plays its feature and controls" ||
          part === "skips, reloads, and jumps its feature";
        try {
          const address = dev.resolvedUrls?.local[0];
          if (!address) throw new Error("The client did not start.");
          await listenToSpeakers(page);
          await page.setViewportSize(start);
          await page.clock.install();
          await server.start({
            game: folder,
            rounds:
              part === "plays its feature and controls"
                ? "feature,small-win,feature,feature,feature"
                : part === "plays its feature"
                  ? "feature,small-win"
                  : part === "skips, reloads, and jumps its feature"
                    ? "feature,feature,feature"
                    : part === "keeps the time of a loss"
                      ? "loss"
                      : part === "keeps the time of a small win"
                        ? "small-win"
                        : "loss,small-win",
          });
          if (
            needsJump ||
            part === "keeps the time of a small win" ||
            part === "keeps the times of other rounds"
          ) {
            await page.route(/\/src\/open-game\.ts(?:\?|$)/, async (route) => {
              const response = await route.fetch();
              const source = await response.text();
              const listener = "input.running.listen(";
              expect(source).toContain(listener);
              await route.fulfill({
                response,
                body: source.replace(
                  listener,
                  "window.jumpInRound = (step) => engine.jumpTo(step); window.snapStage = () => stage.running.snap(); " +
                    listener,
                ),
              });
            });
          }
          const ready = session(page);
          await page.goto(address);
          await ready;
          const spin = page.getByRole("button", { name: "Spin", exact: true });
          const up = page.getByRole("button", { name: "Raise the bet" });
          await expect(up).toBeEnabled();
          await holdTime(page);
          const canvas = page.locator("canvas");
          const picture = async (capture?: string) =>
            canvas.screenshot(
              capture ? { path: info.outputPath(capture) } : {},
            );
          const inspectPicture = async (capture?: string) => {
            const shot = await picture(capture);
            const {
              data,
              info: { channels },
            } = await sharp(shot).raw().toBuffer({ resolveWithObject: true });
            let platePixels = 0;
            let secondBgPixels = 0;
            for (let i = 0; i < data.length; i += channels) {
              const r = data[i]!;
              const g = data[i + 1]!;
              const b = data[i + 2]!;
              if (r === 42 && g === 25 && b === 62) platePixels++;
              const bare = r === 46 && g === 64 && b === 94;
              // Under the 22% black sheet on this medium feature win, (46, 64, 94) becomes ~(36, 50, 73).
              const sheeted =
                Math.abs(r - 36) <= 2 &&
                Math.abs(g - 50) <= 2 &&
                Math.abs(b - 73) <= 2;
              if (bare || sheeted) secondBgPixels++;
            }
            return {
              shot,
              hasPlate: platePixels > 1_000,
              hasSecondBackground: secondBgPixels > 1_000,
            };
          };
          const figure = async (shot: Buffer) => {
            const { width, height } = start;
            const landmark = portrait
              ? {
                  x: 0.018,
                  y:
                    (height - (width * 800) / 448) / 2 / height +
                    (490 * width) / 448 / height,
                  width: 0.24,
                  height: (132 * width) / 448 / height,
                }
              : { x: 0.75, y: 0.36, width: 0.109, height: 0.3 };
            return sharp(shot)
              .extract({
                left: Math.round(landmark.x * width),
                top: Math.round(landmark.y * height),
                width: Math.round(landmark.width * width),
                height: Math.round(landmark.height * height),
              })
              .raw()
              .toBuffer();
          };
          const finishAt = async (started: number) => {
            for (let i = 0; i < 160; i++) {
              if (await up.isEnabled())
                return (await page.evaluate(() => Date.now())) - started;
              await page.clock.runFor(50);
            }
            throw new Error("The round never reached idle.");
          };
          const finishRound = async () => {
            for (let i = 0; i < 80; i++) {
              if (await up.isEnabled()) return;
              await page.clock.runFor(250);
            }
            throw new Error("The round never reached idle.");
          };
          const soundCount = async (sound: string) =>
            (await soundsInOrder(page)).filter((id) => id === sound).length;
          const advanceUntil = async (
            sound: string,
            count: number,
            initialSkipMs = 0,
          ) => {
            if (initialSkipMs > 0) await page.clock.runFor(initialSkipMs);
            for (let i = 0; i < 70 && (await soundCount(sound)) < count; i++)
              await page.clock.runFor(100);
            expect(await soundCount(sound), sound).toBe(count);
          };
          const runLossTiming = async () => {
            const lossStarted = await page.evaluate(() => Date.now());
            await startRound(page);
            await page.clock.runFor(300);
            await picture("spin.png");
            // Loss finishes around 2363 ms; jump the calm mid-spin window before 50 ms stepping.
            await page.clock.runFor(1950);
            const lossAt = await finishAt(lossStarted);
            expect(lossAt).toBeGreaterThanOrEqual(2300);
            expect(lossAt).toBeLessThanOrEqual(2550);
            expect((await inspectPicture()).hasPlate).toBe(false);
          };
          const runSmallWinTiming = async (restingFigure: Buffer) => {
            const lineStarted = await page.evaluate(() => Date.now());
            await startRound(page);
            await advanceUntil("line-win", 1, 2300);
            const onLine = await inspectPicture();
            expect(onLine.hasPlate).toBe(false);
            expect(onLine.hasSecondBackground).toBe(false);
            await advanceUntil("count-up-tick", 1);
            expect(
              (await figure(await picture("line.png"))).equals(restingFigure),
            ).toBe(false);
            // Line win finishes around 3620 ms; jumping to 3470 ms still catches any early finish.
            const lineElapsed =
              (await page.evaluate(() => Date.now())) - lineStarted;
            if (lineElapsed < 3470) {
              await page.clock.runFor(3470 - lineElapsed);
            }
            const lineAt = await finishAt(lineStarted);
            expect(lineAt).toBeGreaterThanOrEqual(3520);
            expect(lineAt).toBeLessThanOrEqual(3820);
            expect(await soundCount("620 ms")).toBe(0);
            await page.clock.runFor(400);
            // Align to the exact same breathing phase (t = 16 ms after snap) as restState.
            await alignBreathing(page);
            expect(await figure(await picture())).toEqual(restingFigure);
          };
          if (
            part === "keeps the times of other rounds" ||
            part === "keeps the time of a loss" ||
            part === "keeps the time of a small win"
          ) {
            if (part !== "keeps the time of a loss") {
              await alignBreathing(page);
            }
            const restState = await inspectPicture("rest.png");
            expect(restState.hasPlate).toBe(false);
            expect(restState.hasSecondBackground).toBe(false);
            const restingFigure = await figure(restState.shot);
            const expectedClosed: [string, string][] = [];
            if (part !== "keeps the time of a small win") {
              await runLossTiming();
              expectedClosed.push(["settled", "0"]);
            }
            if (part !== "keeps the time of a loss") {
              await runSmallWinTiming(restingFigure);
              expectedClosed.push(["settled", "2000000"]);
            }
            expect(server.closed().map(({ as, total }) => [as, total])).toEqual(
              expectedClosed,
            );
            return;
          }

          // No time is measured here, and these rounds need only some of their pictures.
          await drawLess(page);
          const expectedClosed: [string, string][] = [];
          let featureSounds = 0;
          if (
            part === "plays its feature" ||
            part === "plays its feature and controls"
          ) {
            const restState = await inspectPicture("rest.png");
            expect(restState.hasPlate).toBe(false);
            expect(restState.hasSecondBackground).toBe(false);
            await startRound(page);
            await advanceUntil("620 ms", ++featureSounds, 900);
            await page.clock.runFor(1050);
            const feat1 = await inspectPicture("feature.png");
            expect(feat1.hasPlate).toBe(true);
            expect(feat1.hasSecondBackground).toBe(true);
            await page.setViewportSize(portrait ? wide : tall);
            const turned1 = await inspectPicture("turned.png");
            expect(turned1.hasPlate).toBe(true);
            expect(turned1.hasSecondBackground).toBe(true);
            await page.clock.runFor(1450);
            expect((await inspectPicture()).hasPlate).toBe(true);
            await page.clock.runFor(1300);
            await expect(up).toBeEnabled();
            await page.clock.runFor(650);
            const afterFeat1 = await inspectPicture();
            expect(afterFeat1.hasPlate).toBe(false);
            expect(afterFeat1.hasSecondBackground).toBe(false);
            await page.setViewportSize(start);
            const nextLineSound = (await soundCount("line-win")) + 1;
            await startRound(page);
            await advanceUntil("line-win", nextLineSound, 900);
            expect((await inspectPicture()).hasPlate).toBe(false);
            await finishRound();
            await expect(up).toBeEnabled();
            expect((await inspectPicture()).hasPlate).toBe(false);
            expect(await soundCount("620 ms")).toBe(featureSounds);
            expectedClosed.push(["settled", "4000000"], ["settled", "2000000"]);
          }

          if (
            part === "skips, reloads, and jumps its feature" ||
            part === "plays its feature and controls"
          ) {
            await startRound(page);
            await advanceUntil("620 ms", ++featureSounds, 900);
            await page.clock.runFor(320);
            expect((await inspectPicture()).hasPlate).toBe(true);
            await expect(spin).toBeEnabled();
            await page.keyboard.press("Space");
            await expect(up).toBeEnabled();
            const afterSkip = await inspectPicture();
            expect(afterSkip.hasPlate).toBe(false);
            expect(afterSkip.hasSecondBackground).toBe(false);

            await startRound(page);
            await advanceUntil("620 ms", ++featureSounds, 900);
            await page.clock.runFor(320);
            expect((await inspectPicture()).hasPlate).toBe(true);
            const resumed = session(page);
            await page.reload();
            await resumed;
            await expect(up).toBeEnabled();
            const afterReload = await inspectPicture();
            expect(afterReload.hasPlate).toBe(false);
            expect(afterReload.hasSecondBackground).toBe(false);

            await startRound(page);
            await advanceUntil("620 ms", 1, 900);
            await page.clock.runFor(320);
            expect((await inspectPicture()).hasPlate).toBe(true);
            await page.evaluate(() => {
              const jump = Reflect.get(window, "jumpInRound") as (
                step: number,
              ) => void;
              jump(9);
            });
            const afterJump = await inspectPicture();
            expect(afterJump.hasPlate).toBe(false);
            expect(afterJump.hasSecondBackground).toBe(true);
            await page.keyboard.press("Space");
            await expect(up).toBeEnabled();
            expect((await inspectPicture()).hasSecondBackground).toBe(false);
            expectedClosed.push(
              ["settled", "4000000"],
              ["settled", "4000000"],
              ["settled", "4000000"],
            );
          }

          expect(server.closed().map(({ as, total }) => [as, total])).toEqual(
            expectedClosed,
          );

          if (
            start.width === 390 &&
            part === "plays its feature and controls" &&
            process.env.MECHANARIA_3A_CLIP === "1"
          ) {
            await server.kill();
            server.forget();
            await server.start({ game: folder, rounds: "feature" });
            const fresh = session(page);
            await page.reload();
            await fresh;
            await expect(up).toBeEnabled();
            await startRound(page);
            for (let frame = 0; frame < 54; frame++) {
              await picture(`clip/${String(frame).padStart(3, "0")}.png`);
              await page.clock.runFor(100);
            }
          }
        } finally {
          await dev.close();
        }
      });
  }
});

test("dev checks the frontend before serving the game", async () => {
  const folder = await copy();
  const path = join(folder, "game.json");
  const game = JSON.parse(await readFile(path, "utf8")) as {
    frontend: { orchestrations: Record<string, unknown> };
  };
  expect(Object.hasOwn(game.frontend.orchestrations, "drawn")).toBe(true);
  delete game.frontend.orchestrations["drawn"];
  await writeFile(path, JSON.stringify(game));
  await expect(client(folder)).rejects.toThrow(
    /game\.json frontend\/orchestrations:.*drawn/,
  );
});

for (const viewport of [
  { width: 640, height: 360 },
  { width: 390, height: 664 },
  { width: 360, height: 640 },
]) {
  test(`Sample Six plays with its buttons at ${viewport.width} × ${viewport.height}`, async ({
    page,
  }, info) => {
    test.setTimeout(180_000);
    const folder = await copy("sample-six");
    await shortStops(folder);
    const checked = verifyArchive(
      await readFile(join(folder, "math", "sample-six.tar")),
    );
    if (!checked.ok || checked.archive.kind !== "run-package")
      throw new Error("Sample Six has no usable archive");
    const hundred = checked.archive.rounds.find(
      ({ total }) => total === "10000000",
    );
    if (!hundred)
      throw new Error("Sample Six has no round paying ten times the bet");
    await writeFile(
      join(folder, "math", "rounds", "ten-times.json"),
      JSON.stringify(hundred),
    );
    const dev = await client(folder);
    try {
      const address = dev.resolvedUrls?.local[0];
      if (!address) throw new Error("The client did not start.");
      await server.start({
        game: folder,
        rounds: "ten-times",
        balance: "1000000",
      });
      await page.setViewportSize(viewport);
      await page.clock.install();
      const ready = session(page);
      await page.goto(address);
      await ready;
      const spin = page.getByRole("button", { name: "Spin", exact: true });
      const up = page.getByRole("button", { name: "Raise the bet" });
      const down = page.getByRole("button", { name: "Lower the bet" });
      await expect(up).toBeEnabled();
      const scene = BuiltScene.parse(
        JSON.parse(await readFile(join(folder, "scene", "scene.json"), "utf8")),
      );
      const layout =
        scene.layouts[
          viewport.width > viewport.height ? "landscape" : "portrait"
        ]!;
      const fit = fitScene(viewport, layout.size, layout.safeArea);
      const position = (id: string) => {
        const at = layout.placements[id]!.position;
        return {
          x: fit.x + fit.scale * (layout.safeArea.x + at.x),
          y: fit.y + fit.scale * (layout.safeArea.y + at.y),
        };
      };
      const press = (id: string, dx = 0, dy = 0) => {
        const { x, y } = position(id);
        return page.mouse.click(x + dx, y + dy);
      };
      await page
        .locator("canvas")
        .screenshot({ path: info.outputPath("rest.png") });
      await press("bet-plus", 21.5);
      await expect(down).toBeEnabled();
      await press("bet-minus", 0, -21.5);
      await expect(down).toBeDisabled();
      for (let level = 0; level < 3; level++) await press("bet-plus");
      await expect(up).toBeDisabled();
      await holdTime(page);
      await expect(spin).toBeEnabled();
      await startRound(page, () => press("spin-button"));
      await page.clock.runFor(16_000);
      await expect(down).toBeEnabled();
      expect(server.closed()).toMatchObject([
        { as: "settled", bet: "1000", total: "10000000" },
      ]);
      const picture = await page
        .locator("canvas")
        .screenshot({ path: info.outputPath("win.png") });
      {
        const {
          data,
          info: { width, channels },
        } = await sharp(picture).raw().toBuffer({ resolveWithObject: true });
        const luminance = (x: number, y: number) => {
          const at = (y * width + x) * channels;
          const linear = (offset: number) => {
            const value = data[at + offset]! / 255;
            return value <= 0.04045
              ? value / 12.92
              : ((value + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * linear(0) + 0.7152 * linear(1) + 0.0722 * linear(2);
        };
        // The 360px view is 8% narrower than the smallest portrait view in the plan.
        const fullRows = viewport.width === 360 ? 11 : 12;
        // The boxes give each digit 10px at 17px. A system font with wider digits is drawn smaller to fit.
        const digitWidth = await page.evaluate(() => {
          const context = document.createElement("canvas").getContext("2d")!;
          context.font = "bold 17px system-ui, sans-serif";
          return context.measureText("0").width;
        });
        const minimumRows = Math.floor(fullRows * Math.min(1, 10 / digitWidth));
        info.annotations.push({
          type: "digits",
          description: `${digitWidth}px wide, at least ${minimumRows} rows`,
        });
        for (const part of ["balance", "bet", "win"] as const) {
          const mode =
            viewport.width > viewport.height ? "landscape" : "portrait";
          const plate = scene.variants.find(
            ({ id }) => id === `${part}-plate-${mode}`,
          )!;
          const scale =
            fit.scale * layout.placements[part + "-readout"]!.scaleX;
          const plateWidth = plate.crop.output.width * scale;
          const { x, y } = position(part + "-readout");
          const left = Math.ceil(x - plateWidth / 2 + 3);
          const right = Math.floor(x + plateWidth / 2 - 3);
          const ground = luminance(Math.floor(x), Math.floor(y));
          expect(ground, part + " sits on a dark plate").toBeLessThan(0.035);
          for (const [index, center] of [
            y - 18 * scale,
            y + 18 * scale,
          ].entries()) {
            const rows: number[] = [];
            for (let yy = Math.ceil(center - 9); yy < center + 9; yy++) {
              for (let xx = left; xx <= right; xx++) {
                if ((luminance(xx, yy) + 0.05) / (ground + 0.05) >= 4.5) {
                  rows.push(yy);
                  break;
                }
              }
            }
            expect(
              rows.length,
              `${part} line ${index + 1} has ${minimumRows} rows at 4.5:1`,
            ).toBeGreaterThanOrEqual(minimumRows);
          }
        }
      }
    } finally {
      await dev.close();
    }
  });
}

test("Sample Six places special-win clear of every forbidden area at all five sizes", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const folder = await copy("sample-six");
  await shortStops(folder);
  const scene = BuiltScene.parse(
    JSON.parse(await readFile(join(folder, "scene", "scene.json"), "utf8")),
  );
  const dev = await client(folder);
  const sizes = [
    { width: 640, height: 360 },
    { width: 1280, height: 720 },
    { width: 390, height: 664 },
    { width: 390, height: 844 },
    { width: 360, height: 640 },
  ];
  try {
    const address = dev.resolvedUrls?.local[0];
    if (!address) throw new Error("The client did not start.");
    await listenToSpeakers(page);
    await page.clock.install();
    await server.start({ game: folder, rounds: "feature" });
    await page.setViewportSize(sizes[0]!);
    const ready = session(page);
    await page.goto(address);
    await ready;
    const up = page.getByRole("button", { name: "Raise the bet" });
    await expect(up).toBeEnabled();
    await holdTime(page);
    await startRound(page);
    for (let i = 0; i < 70; i++) {
      if ((await soundsInOrder(page)).includes("620 ms")) break;
      await page.clock.runFor(100);
    }
    await page.clock.runFor(650);

    for (const viewport of sizes) {
      await page.setViewportSize(viewport);
      const mode = viewport.width > viewport.height ? "landscape" : "portrait";
      const layout = scene.layouts[mode]!;
      const fit = fitScene(viewport, layout.size, layout.safeArea);
      const boxOf = (id: string, parentId?: string) => {
        const p = layout.placements[id]!;
        const parentP = parentId ? layout.placements[parentId]! : undefined;
        const el = scene.hierarchy.elements.find((e) => e.id === id);
        const faceId =
          el && el.kind === "group" && el.children?.length
            ? el.children[0]
            : undefined;
        const faceEl = faceId
          ? scene.hierarchy.elements.find((e) => e.id === faceId)
          : undefined;
        const vid =
          el && "variantId" in el && el.variantId
            ? el.variantId
            : faceEl && "variantId" in faceEl && faceEl.variantId
              ? faceEl.variantId
              : undefined;
        const v = vid ? scene.variants.find((x) => x.id === vid) : undefined;
        const scaleX = p.scaleX * (parentP?.scaleX ?? 1);
        const scaleY = p.scaleY * (parentP?.scaleY ?? 1);
        const posX = parentP
          ? parentP.position.x + p.position.x * parentP.scaleX
          : p.position.x;
        const posY = parentP
          ? parentP.position.y + p.position.y * parentP.scaleY
          : p.position.y;
        const w = (v?.crop.output.width ?? 0) * scaleX * fit.scale;
        const h = (v?.crop.output.height ?? 0) * scaleY * fit.scale;
        const px = (v?.pivot.x ?? 0) * scaleX * fit.scale;
        const py = (v?.pivot.y ?? 0) * scaleY * fit.scale;
        return {
          x: fit.x + (layout.safeArea.x + posX) * fit.scale - px,
          y: fit.y + (layout.safeArea.y + posY) * fit.scale - py,
          width: w,
          height: h,
        };
      };
      const reelArea = layout.placements["reel-area"]!;
      const opening =
        mode === "landscape"
          ? {
              x: fit.x + scene.grid.opening.x * fit.scale,
              y: fit.y + scene.grid.opening.y * fit.scale,
              width: scene.grid.opening.width * fit.scale,
              height: scene.grid.opening.height * fit.scale,
            }
          : {
              x:
                fit.x +
                (layout.safeArea.x +
                  reelArea.position.x +
                  (scene.grid.opening.x - scene.layouts.landscape.safeArea.x) *
                    reelArea.scaleX) *
                  fit.scale,
              y:
                fit.y +
                (layout.safeArea.y +
                  reelArea.position.y +
                  (scene.grid.opening.y - scene.layouts.landscape.safeArea.y) *
                    reelArea.scaleY) *
                  fit.scale,
              width: scene.grid.opening.width * reelArea.scaleX * fit.scale,
              height: scene.grid.opening.height * reelArea.scaleY * fit.scale,
            };
      const manifest = JSON.parse(
        await readFile(join(folder, "assets", "manifest.json"), "utf8"),
      ) as { images: Record<string, { levels: { file: string }[] }> };
      const alphas = new Map<
        string,
        { width: number; height: number; data: Buffer }
      >();
      const alphaOf = async (variantId: string) => {
        let cached = alphas.get(variantId);
        if (!cached) {
          const file = manifest.images[variantId]?.levels[0]?.file;
          if (!file) throw new Error("Missing image " + variantId);
          const { data, info } = await sharp(join(folder, "assets", file))
            .ensureAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true });
          cached = { width: info.width, height: info.height, data };
          alphas.set(variantId, cached);
        }
        return cached;
      };
      const boxAndMask = async (
        id: string,
        variantOverride?: string,
        parentId?: string,
      ) => {
        const box = boxOf(id, parentId);
        const el = scene.hierarchy.elements.find((e) => e.id === id);
        const vid =
          variantOverride ??
          (el && "variantId" in el && el.variantId ? el.variantId : undefined);
        const mask = vid ? await alphaOf(vid) : undefined;
        return { ...box, mask };
      };
      const sign = await boxAndMask("special-win");
      const second =
        scene.looks?.[0]?.portraitPictures ?? scene.looks?.[0]?.pictures ?? {};
      const secondLand = scene.looks?.[0]?.pictures ?? {};
      const secondId = (id: string) =>
        mode === "portrait" ? second[id] : secondLand[id];
      const forbidden = [
        { ...opening, mask: undefined },
        await boxAndMask("game-logo"),
        await boxAndMask("piece-plant"),
        ...(secondId("piece-plant")
          ? [await boxAndMask("piece-plant", secondId("piece-plant"))]
          : []),
        await boxAndMask("piece-gardener"),
        await boxAndMask("shadow-piece-gardener", undefined, "piece-gardener"),
        { ...boxOf("bet-minus"), mask: undefined },
        { ...boxOf("bet-plus"), mask: undefined },
        { ...boxOf("spin-button"), mask: undefined },
        ...(["balance", "bet", "win"] as const).map((name) => {
          const p = layout.placements[`${name}-readout`]!;
          const v = scene.variants.find(
            ({ id }) => id === `${name}-plate-${mode}`,
          )!;
          const w = v.crop.output.width * p.scaleX * fit.scale;
          const h = v.crop.output.height * p.scaleY * fit.scale;
          return {
            x: fit.x + (layout.safeArea.x + p.position.x) * fit.scale - w / 2,
            y: fit.y + (layout.safeArea.y + p.position.y) * fit.scale - h / 2,
            width: w,
            height: h,
            mask: undefined,
          };
        }),
      ];
      expect(forbidden.length, `${viewport.width}x${viewport.height}`).toBe(12);
      for (const area of forbidden) {
        expect(
          area.width > 0 && area.height > 0,
          `${viewport.width}x${viewport.height} area size`,
        ).toBe(true);
        const x0 = Math.max(Math.floor(sign.x), Math.floor(area.x));
        const x1 = Math.min(
          Math.ceil(sign.x + sign.width),
          Math.ceil(area.x + area.width),
        );
        const y0 = Math.max(Math.floor(sign.y), Math.floor(area.y));
        const y1 = Math.min(
          Math.ceil(sign.y + sign.height),
          Math.ceil(area.y + area.height),
        );
        let overlapPixels = 0;
        for (let py = y0; py < y1; py++) {
          for (let px = x0; px < x1; px++) {
            const sx = Math.floor(
              ((px + 0.5 - sign.x) / sign.width) * sign.mask!.width,
            );
            const sy = Math.floor(
              ((py + 0.5 - sign.y) / sign.height) * sign.mask!.height,
            );
            if (
              sx < 0 ||
              sy < 0 ||
              sx >= sign.mask!.width ||
              sy >= sign.mask!.height ||
              !sign.mask!.data[(sy * sign.mask!.width + sx) * 4 + 3]
            )
              continue;
            if (area.mask) {
              const ax = Math.floor(
                ((px + 0.5 - area.x) / area.width) * area.mask.width,
              );
              const ay = Math.floor(
                ((py + 0.5 - area.y) / area.height) * area.mask.height,
              );
              if (
                ax < 0 ||
                ay < 0 ||
                ax >= area.mask.width ||
                ay >= area.mask.height ||
                !area.mask.data[(ay * area.mask.width + ax) * 4 + 3]
              )
                continue;
            }
            overlapPixels++;
          }
        }
        expect(overlapPixels, `${viewport.width}x${viewport.height}`).toBe(0);
      }
      // Also confirm the sign plate is visibly drawn on screen at its box.
      const canvasBox = await page.locator("canvas").boundingBox();
      if (!canvasBox) throw new Error("Missing canvas");
      const shot = await page.screenshot({
        clip: {
          x: Math.round(canvasBox.x + sign.x),
          y: Math.round(canvasBox.y + sign.y),
          width: Math.round(sign.width),
          height: Math.round(sign.height),
        },
      });
      const { data, info } = await sharp(shot)
        .raw()
        .toBuffer({ resolveWithObject: true });
      let platePixels = 0;
      for (let i = 0; i < data.length; i += info.channels) {
        if (data[i] === 42 && data[i + 1] === 25 && data[i + 2] === 62)
          platePixels++;
      }
      expect(platePixels).toBeGreaterThan(200);
    }
  } finally {
    await dev.close();
  }
});

const uniqueCells = (
  positions: readonly (readonly [number, number])[],
): [number, number][] => {
  const seen = new Set<string>();
  const result: [number, number][] = [];
  for (const [reel, row] of positions) {
    const key = `${reel},${row}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push([reel, row]);
  }
  return result.sort(([ar, arow], [br, brow]) => ar - br || arow - brow);
};

async function markedCellsIn(
  page: Page,
  targetScene: ReturnType<typeof BuiltScene.parse>,
  viewport: { width: number; height: number },
) {
  const mode = viewport.width > viewport.height ? "landscape" : "portrait";
  const layout = targetScene.layouts[mode]!;
  const fit = fitScene(viewport, layout.size, layout.safeArea);
  const reelArea = layout.placements["reel-area"]!;
  const open =
    mode === "landscape"
      ? {
          x: fit.x + targetScene.grid.opening.x * fit.scale,
          y: fit.y + targetScene.grid.opening.y * fit.scale,
          width: targetScene.grid.opening.width * fit.scale,
          height: targetScene.grid.opening.height * fit.scale,
        }
      : {
          x:
            fit.x +
            (layout.safeArea.x +
              reelArea.position.x +
              (targetScene.grid.opening.x -
                targetScene.layouts.landscape.safeArea.x) *
                reelArea.scaleX) *
              fit.scale,
          y:
            fit.y +
            (layout.safeArea.y +
              reelArea.position.y +
              (targetScene.grid.opening.y -
                targetScene.layouts.landscape.safeArea.y) *
                reelArea.scaleY) *
              fit.scale,
          width: targetScene.grid.opening.width * reelArea.scaleX * fit.scale,
          height: targetScene.grid.opening.height * reelArea.scaleY * fit.scale,
        };
  const shot = await page.locator("canvas").screenshot();
  const { data, info } = await sharp(shot)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const cellW = open.width / 5;
  const cellH = open.height / 3;
  const found: [number, number][] = [];
  for (let reel = 0; reel < 5; reel++) {
    for (let row = 0; row < 3; row++) {
      const x0 = Math.round(open.x + reel * cellW);
      const y0 = Math.round(open.y + row * cellH);
      const dyStart = Math.round(cellH * 0.15);
      const dyEnd = Math.round(cellH * 0.85);
      const dxStart = Math.round(cellW * 0.03);
      const dxEnd = Math.ceil(cellW * 0.12);
      let goldRows = 0;
      for (let dy = dyStart; dy < dyEnd; dy++) {
        let rowHasGold = false;
        for (let dx = dxStart; dx < dxEnd && !rowHasGold; dx++) {
          const idx = ((y0 + dy) * info.width + (x0 + dx)) * info.channels;
          const r = data[idx]!;
          const g = data[idx + 1]!;
          const b = data[idx + 2]!;
          if (
            (r > 145 && g > 130 && b < 135 && r - b > 32) ||
            (r > 180 && g > 160 && b < 190 && r - b > 50)
          ) {
            rowHasGold = true;
          }
        }
        if (rowHasGold) goldRows++;
      }
      const hasBox =
        goldRows >= Math.max(4, Math.floor((dyEnd - dyStart) * 0.6));
      if (hasBox) found.push([reel, row]);
    }
  }
  return found;
}

test("Sample Six keeps all winning gold boxes through count, turn, and jump until round-completed", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const folder = await copy("sample-six");
  await shortStops(folder);
  await boxesLook(folder);
  const checked = verifyArchive(
    await readFile(join(folder, "math", "sample-six.tar")),
  );
  if (!checked.ok || checked.archive.kind !== "run-package")
    throw new Error("Sample Six has no usable archive");
  const rounds = checked.archive.rounds.flatMap((rd) => {
    const res = checkRecordedRound(rd);
    return res.ok ? [res.value] : [];
  });
  const pick = (wantLines: (n: number) => boolean, wantFeature: number) =>
    rounds.find((rd) => {
      if (BigInt(rd.total) <= BigInt(rd.wager)) return false;
      const ev = rd.events.find(
        (e) => e.payload.kind === "win-rules-evaluated",
      );
      if (!ev || ev.payload.kind !== "win-rules-evaluated") return false;
      const acc = ev.payload.candidates.filter(
        (c) => c.disposition === "accepted",
      );
      const lines = acc.filter((c) => c.ruleId !== "feature").length;
      const feat = acc.filter((c) => c.ruleId === "feature").length;
      return wantLines(lines) && feat === wantFeature;
    });
  const cases = [
    ["one-line", pick((n) => n === 1, 0)],
    ["several-lines", pick((n) => n >= 2, 0)],
    ["feature-only", pick((n) => n === 0, 1)],
    ["feature-and-line", pick((n) => n >= 1, 1)],
  ] as const;
  for (const [name, round] of cases) {
    if (!round) throw new Error(`Missing recorded round for ${name}`);
    await writeFile(
      join(folder, "math", "rounds", `${name}.json`),
      JSON.stringify(round),
    );
  }
  const scene = BuiltScene.parse(
    JSON.parse(await readFile(join(folder, "scene", "scene.json"), "utf8")),
  );
  const dev = await client(folder);
  try {
    const address = dev.resolvedUrls?.local[0];
    if (!address) throw new Error("The client did not start.");
    await listenToSpeakers(page);
    await page.setViewportSize({ width: 640, height: 360 });
    await page.clock.install();
    await server.start({
      game: folder,
      rounds: cases.map(([name]) => name).join(","),
    });
    await page.route(/\/src\/open-game\.ts(?:\?|$)/, async (route) => {
      const response = await route.fetch();
      const source = await response.text();
      const listener = "input.running.listen(";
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
    await drawLess(page);

    for (const [name, round] of cases) {
      if (!round) continue;
      const ev = round.events.find(
        (e) => e.payload.kind === "win-rules-evaluated",
      );
      if (!ev || ev.payload.kind !== "win-rules-evaluated") continue;
      const cells = uniqueCells(
        ev.payload.candidates
          .filter((c) => c.disposition === "accepted")
          .flatMap((c) => c.positions),
      );
      expect(cells.length, `${name} accepted cells`).toBeGreaterThan(0);
      const countTicksBefore = (await soundsInOrder(page)).filter(
        (s) => s === "count-up-tick",
      ).length;
      await page.setViewportSize({ width: 640, height: 360 });
      await startRound(page);
      await page.clock.runFor(1000);
      for (let i = 0; i < 80; i++) {
        const ticks = (await soundsInOrder(page)).filter(
          (s) => s === "count-up-tick",
        ).length;
        if (ticks > countTicksBefore) break;
        await page.clock.runFor(100);
      }
      // With one line its box has stood before the count starts, and a 160 ms ease is left to
      // settle. With several the count starts with their boxes: a box takes 560 ms to arrive,
      // and each reel starts 110 ms after the one before it.
      const severalLines =
        ev.payload.candidates.filter((c) => c.disposition === "accepted")
          .length > 1;
      await page.clock.runFor(severalLines ? 1000 : 200);
      expect(
        await markedCellsIn(page, scene, { width: 640, height: 360 }),
        `${name} landscape count`,
      ).toEqual(cells);
      await page.setViewportSize({ width: 390, height: 844 });
      expect(
        await markedCellsIn(page, scene, { width: 390, height: 844 }),
        `${name} portrait turn`,
      ).toEqual(cells);
      if (name === "feature-only") {
        await page.clock.runFor(1500);
        expect(
          await markedCellsIn(page, scene, { width: 390, height: 844 }),
          `${name} cheer`,
        ).toEqual(cells);
      }
      const awardStep =
        round.events.findIndex((e) => e.payload.kind === "award-applied") + 1;
      const soundsBeforeJump = (await soundsInOrder(page)).length;
      await page.evaluate((step) => {
        const jump = Reflect.get(window, "jumpInRound") as (
          step: number,
        ) => void;
        jump(step);
      }, awardStep);
      expect((await soundsInOrder(page)).length).toBe(soundsBeforeJump);
      expect(
        await markedCellsIn(page, scene, { width: 390, height: 844 }),
        `${name} jump`,
      ).toEqual(cells);
      await page.keyboard.press("Space");
      await expect(up).toBeEnabled();
      expect(
        await markedCellsIn(page, scene, { width: 390, height: 844 }),
        `${name} ended`,
      ).toEqual([]);
    }
  } finally {
    await dev.close();
  }
});

test("Pocket Lines keeps all winning gold boxes through count until round-completed", async ({
  page,
}) => {
  const pocketFolder = await copy("pocket-lines");
  await shortStops(pocketFolder);
  const pocketScene = BuiltScene.parse(
    JSON.parse(
      await readFile(join(pocketFolder, "scene", "scene.json"), "utf8"),
    ),
  );
  const pocketWin = JSON.parse(
    await readFile(join(pocketFolder, "math", "rounds", "win.json"), "utf8"),
  ) as {
    events: {
      payload: {
        kind: string;
        candidates?: { disposition: string; positions: [number, number][] }[];
      };
    }[];
  };
  const pocketEv = pocketWin.events.find(
    (e) => e.payload.kind === "win-rules-evaluated",
  );
  const pocketCells = uniqueCells(
    pocketEv?.payload.candidates
      ?.filter((c) => c.disposition === "accepted")
      .flatMap((c) => c.positions) ?? [],
  );
  expect(pocketCells.length, "pocket-lines accepted cells").toBeGreaterThan(0);
  const pocketDev = await client(pocketFolder);
  try {
    const address = pocketDev.resolvedUrls?.local[0];
    if (!address) throw new Error("The client did not start.");
    await listenToSpeakers(page);
    await page.setViewportSize({ width: 640, height: 360 });
    await page.clock.install();
    await server.start({ game: pocketFolder, rounds: "win" });
    const ready = session(page);
    await page.goto(address);
    await ready;
    const up = page.getByRole("button", { name: "Raise the bet" });
    await expect(up).toBeEnabled();
    await holdTime(page);
    await drawLess(page);
    const ticksBefore = (await soundsInOrder(page)).filter(
      (s) => s === "count-up-tick",
    ).length;
    await startRound(page);
    for (let i = 0; i < 80; i++) {
      const ticks = (await soundsInOrder(page)).filter(
        (s) => s === "count-up-tick",
      ).length;
      if (ticks > ticksBefore) break;
      await page.clock.runFor(100);
    }
    // The boxes of all wins arrive together as the count starts, and are fully there 560 ms on.
    await page.clock.runFor(600);
    expect(
      await markedCellsIn(page, pocketScene, { width: 640, height: 360 }),
      "pocket-lines landscape count",
    ).toEqual(pocketCells);
    await page.clock.runFor(16_000);
    await expect(up).toBeEnabled();
    expect(
      await markedCellsIn(page, pocketScene, { width: 640, height: 360 }),
      "pocket-lines ended",
    ).toEqual([]);
  } finally {
    await pocketDev.close();
  }
});

test.describe("Pocket Lines animations and lazy motion loading", () => {
  test("a game without animations loads no part of the motion library", async ({
    page,
  }) => {
    const folder = await copy("sample-six");
    const scenePath = join(folder, "scene", "scene.json");
    const sceneDoc = JSON.parse(await readFile(scenePath, "utf8")) as Record<
      string,
      unknown
    >;
    delete sceneDoc["animation"];
    await writeFile(scenePath, JSON.stringify(sceneDoc));
    const dev = await client(folder);
    const requested: string[] = [];
    page.on("request", (request) => requested.push(request.url()));
    try {
      const address = dev.resolvedUrls?.local[0];
      if (!address) throw new Error("The client did not start.");
      await server.start({ game: folder, rounds: "loss" });
      await page.setViewportSize({ width: 640, height: 360 });
      const ready = session(page);
      await page.goto(address);
      await ready;
      const up = page.getByRole("button", { name: "Raise the bet" });
      await expect(up).toBeEnabled();
      const response = page.waitForResponse(
        (answer) => new URL(answer.url()).pathname === "/api/spin",
      );
      await page.keyboard.press("Space");
      await response;
      await expect(up).toBeEnabled();
      const motionRequests = requested.filter((url) =>
        /shared\/motion|@slotbench\/motion|engine\/frontend\/src\/motion|systems\/stage\/motion|scene\/motion-/i.test(
          url,
        ),
      );
      expect(motionRequests).toEqual([]);
    } finally {
      await dev.close();
    }
  });

  test("Pocket Lines plays its win flourish sequence, fires its chime marker sound, and returns to rest", async ({
    page,
  }) => {
    const folder = await copy("pocket-lines");
    await shortStops(folder);
    const dev = await client(folder);
    const requested: string[] = [];
    page.on("request", (request) => requested.push(request.url()));
    try {
      const address = dev.resolvedUrls?.local[0];
      if (!address) throw new Error("The client did not start.");
      await listenToSpeakers(page);
      await page.setViewportSize({ width: 800, height: 450 });
      await page.clock.install();
      await server.start({ game: folder, rounds: "win,win" });
      const ready = session(page);
      await page.goto(address);
      await ready;
      const up = page.getByRole("button", { name: "Raise the bet" });
      await expect(up).toBeEnabled();
      expect(
        requested.some((url) =>
          /\/game\/scene\/motion-[0-9a-f]{8}\.json$/.test(url),
        ),
      ).toBe(true);
      await holdTime(page);
      await drawLess(page);
      await startRound(page);
      // Advance through spin, two line highlights (2x line-win), and one combined counter count
      // (which claims consecutive award-applied events). Its non-blocking win-flourish sequence
      // starts as the button becomes free, so advance past its 620 ms length so its 180 ms
      // `chime` marker fires `button-click` once and the nod returns to rest.
      for (let i = 0; i < 160 && !(await up.isEnabled()); i += 1) {
        await page.clock.runFor(100);
      }
      await expect(up).toBeEnabled();
      await page.clock.runFor(700);
      const sounds = await soundsInOrder(page);
      expect(sounds.filter((id) => id === "button-click")).toHaveLength(1);
      expect(server.closed()).toHaveLength(1);

      // A reload while the next round's flourish plays, before its chime, does not bring it back.
      await startRound(page);
      for (let i = 0; i < 400 && !(await up.isEnabled()); i += 1) {
        await page.clock.runFor(40);
      }
      await expect(up).toBeEnabled();
      const heard = (await soundsInOrder(page)).filter(
        (id) => id === "button-click",
      ).length;
      expect(heard, "the chime has not sounded yet").toBe(1);
      const reloaded = session(page);
      await page.reload();
      await reloaded;
      await expect(up).toBeEnabled();
      await holdTime(page);
      await page.clock.runFor(1500);
      expect(
        (await soundsInOrder(page)).filter((id) => id === "button-click"),
      ).toHaveLength(0);
    } finally {
      await dev.close();
    }
  });

  const clientRoot = fileURLToPath(new URL("../", import.meta.url));
  async function addOrphanAnimationPicture(folder: string, bytes?: Uint8Array) {
    const scenePath = join(folder, "scene/scene.json");
    const scene = JSON.parse(await readFile(scenePath, "utf8")) as {
      animation: { motion: string; pictures: string[]; fitted: unknown[] };
    };
    scene.animation.pictures = [...scene.animation.pictures, "orphan"];
    await writeFile(scenePath, JSON.stringify(scene));
    const manifestPath = join(folder, "assets/manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      images: Record<string, { levels: { file: string }[] }>;
    };
    manifest.images["orphan"] = { levels: [{ file: "images/orphan.png" }] };
    await writeFile(manifestPath, JSON.stringify(manifest));
    if (bytes) {
      await writeFile(join(folder, "assets/images/orphan.png"), bytes);
    }
  }

  async function buildFolder(folder: string, out: string) {
    await promisify(execFile)(
      process.execPath,
      [join(clientRoot, "build-game.mjs")],
      {
        cwd: clientRoot,
        env: { ...process.env, MECHANARIA_GAME: folder, MECHANARIA_OUT: out },
      },
    );
  }

  async function serveBuilt(out: string) {
    const previousPort = process.env.MECHANARIA_SERVER_PORT;
    const previousOut = process.env.MECHANARIA_OUT;
    process.env.MECHANARIA_SERVER_PORT = serverPort;
    process.env.MECHANARIA_OUT = out;
    try {
      const srv = await preview({
        root: clientRoot,
        configFile,
        build: { outDir: out },
        preview: { port: 0, strictPort: true },
      });
      return { srv, out };
    } finally {
      if (previousPort === undefined) delete process.env.MECHANARIA_SERVER_PORT;
      else process.env.MECHANARIA_SERVER_PORT = previousPort;
      if (previousOut === undefined) delete process.env.MECHANARIA_OUT;
      else process.env.MECHANARIA_OUT = previousOut;
    }
  }

  async function openBuilt(folder: string, name: string) {
    const out = join(temp, name);
    await buildFolder(folder, out);
    return serveBuilt(out);
  }

  let sharedAnimRoot: string;
  let sharedOrphanFolder: string;
  let sharedHalfBytes: Uint8Array;
  let sharedBuiltValidOut: string;
  let sharedBuiltMotionChunks: string[];

  test.beforeAll(async ({ browserName }, info) => {
    void browserName;
    sharedAnimRoot = await mkdtemp(
      join(tmpdir(), `mechanaria-anim-w${info.workerIndex}-`),
    );
    sharedOrphanFolder = await copyGame(sharedAnimRoot, "pocket-lines");
    await shortStops(sharedOrphanFolder);
    const spinBytes = await readFile(
      join(sharedOrphanFolder, "assets/images/spin.png"),
    );
    sharedHalfBytes = spinBytes.subarray(0, Math.floor(spinBytes.length / 2));
    await addOrphanAnimationPicture(sharedOrphanFolder, spinBytes);
    sharedBuiltValidOut = join(sharedAnimRoot, "built-valid");
    await buildFolder(sharedOrphanFolder, sharedBuiltValidOut);
    sharedBuiltMotionChunks = (
      await readdir(join(sharedBuiltValidOut, "assets"))
    )
      .filter((file) => /^motion-.*\.js$/.test(file))
      .sort();
  });

  test.afterAll(async () => {
    if (sharedAnimRoot) {
      await rm(sharedAnimRoot, { recursive: true, force: true });
    }
  });

  for (const mode of ["served", "built"] as const) {
    const clockedPages = new WeakSet<Page>();
    const slowerPages = new WeakSet<Page>();
    const playBrokenCheck = async (
      page: Page,
      url: string,
      expectedWarning: RegExp,
      roundCount: number,
    ) => {
      const warnings: string[] = [];
      const onConsole = (msg: { type: () => string; text: () => string }) => {
        if (msg.type() === "warning" && !msg.text().startsWith("[.WebGL-")) {
          warnings.push(msg.text());
        }
      };
      if (!clockedPages.has(page)) {
        await page.clock.install();
        clockedPages.add(page);
      }
      page.on("console", onConsole);
      try {
        const ready = session(page);
        await page.goto(url);
        await ready;
        await expect(page.getByRole("alert")).toHaveCount(0);
        const up = page.getByRole("button", { name: "Raise the bet" });
        await expect(up).toBeEnabled();
        expect(
          warnings.some((text) => expectedWarning.test(text)),
          `expected warning matching ${String(expectedWarning)}, got: ${warnings.join(" | ")}`,
        ).toBe(true);
        await holdTime(page);
        if (!slowerPages.has(page)) {
          await drawLess(page);
          slowerPages.add(page);
        }
        await startRound(page);
        // Let the win round finish naturally by advancing the held clock without skipping.
        for (let i = 0; i < 64 && !(await up.isEnabled()); i += 1) {
          await page.clock.runFor(250);
        }
        await expect(up).toBeEnabled();
        await expect.poll(() => server.closed()).toHaveLength(roundCount);
        return warnings;
      } finally {
        page.off("console", onConsole);
        await page.clock.resume();
      }
    };

    const openOrphanClient = async () =>
      mode === "served"
        ? { srv: await client(sharedOrphanFolder), out: undefined }
        : serveBuilt(sharedBuiltValidOut);

    const requestFailureCases = [
      {
        name: "aborted animation-only picture",
        expectedWarning: /orphan\.png/,
        install: (page: Page) =>
          page.route("**/game/assets/images/orphan.png", (route) =>
            route.abort(),
          ),
      },
      {
        name: "half animation-only picture",
        expectedWarning: /orphan/,
        install: (page: Page) =>
          page.route("**/game/assets/images/orphan.png", (route) =>
            route.fulfill({
              contentType: "image/png",
              body: Buffer.from(sharedHalfBytes),
            }),
          ),
      },
      {
        name: "aborted motion JSON",
        expectedWarning: /scene\/motion-[0-9a-f]{8}\.json/,
        install: (page: Page) =>
          page.route(/\/game\/scene\/motion-[0-9a-f]{8}\.json$/, (route) =>
            route.abort(),
          ),
      },
    ] as const;

    for (const failure of requestFailureCases) {
      test(`${failure.name} opens cleanly and completes a round in the ${mode} game`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 640, height: 360 });
        const opened = await openOrphanClient();
        const address = opened.srv.resolvedUrls?.local[0];
        if (!address) throw new Error(`The ${mode} client did not start.`);
        try {
          await server.start({ game: sharedOrphanFolder, rounds: "win" });
          await failure.install(page);
          await playBrokenCheck(page, address, failure.expectedWarning, 1);
        } finally {
          await opened.srv.close();
        }
      });
    }

    for (const importSlot of ["first", "remaining"] as const) {
      test(`aborted ${importSlot} motion import opens cleanly and completes a round in the ${mode} game`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 640, height: 360 });
        const opened = await openOrphanClient();
        const address = opened.srv.resolvedUrls?.local[0];
        if (!address) throw new Error(`The ${mode} client did not start.`);
        const allPatterns: readonly RegExp[] =
          mode === "served"
            ? [
                /\/engine\/frontend\/src\/motion\/index\.ts(?:\?|$)/,
                /\/systems\/stage\/motion\.ts(?:\?|$)/,
              ]
            : sharedBuiltMotionChunks.map(
                (file) =>
                  new RegExp(`/assets/${file.replaceAll(".", "\\.")}(?:\\?|$)`),
              );
        expect(allPatterns.length).toBeGreaterThanOrEqual(2);
        const patterns =
          importSlot === "first"
            ? allPatterns.slice(0, 1)
            : allPatterns.slice(1);
        try {
          await server.start({
            game: sharedOrphanFolder,
            rounds: Array.from({ length: patterns.length }, () => "win").join(
              ",",
            ),
          });
          let roundsCompleted = 0;
          for (const pattern of patterns) {
            await page.route(pattern, (route) => route.abort());
            await playBrokenCheck(
              page,
              address,
              /motion|Failed to fetch dynamically imported module|import/i,
              ++roundsCompleted,
            );
            await page.unroute(pattern);
          }
        } finally {
          await opened.srv.close();
        }
      });
    }

    test(`aborted required scene picture refuses to start in the ${mode} game`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 640, height: 360 });
      const opened = await openOrphanClient();
      const address = opened.srv.resolvedUrls?.local[0];
      if (!address) throw new Error(`The ${mode} client did not start.`);
      try {
        await server.start({ game: sharedOrphanFolder, rounds: "win" });
        await page.route("**/game/assets/images/spin.png", (route) =>
          route.abort(),
        );
        await page.goto(address);
        await expect(page.getByRole("alert")).toContainText(
          "Could not load images/spin.png.",
        );
      } finally {
        await opened.srv.close();
      }
    });

    for (const source of ["scene-pictures", "motion-only"] as const) {
      for (const variant of ["missing-file", "half-file"] as const) {
        test(`broken ${source} ${variant} opens cleanly and completes a round in the ${mode} game`, async ({
          page,
        }) => {
          await page.setViewportSize({ width: 640, height: 360 });
          const spinBytes = await readFile(
            join(await copy("pocket-lines"), "assets/images/spin.png"),
          );
          const halfBytes = spinBytes.subarray(
            0,
            Math.floor(spinBytes.length / 2),
          );
          const brokenRoot = await mkdtemp(join(temp, `${source}-${variant}-`));
          const brokenFolder = await copyGame(brokenRoot, "pocket-lines");
          if (source === "scene-pictures") {
            await addOrphanAnimationPicture(
              brokenFolder,
              variant === "half-file" ? halfBytes : undefined,
            );
          } else {
            const scenePath = join(brokenFolder, "scene/scene.json");
            const sceneJson = JSON.parse(await readFile(scenePath, "utf8")) as {
              animation: {
                motion: string;
                pictures: string[];
                fitted: unknown[];
              };
            };
            const oldFile = motionFileName(sceneJson.animation.motion);
            const motionJson = JSON.parse(
              await readFile(join(brokenFolder, oldFile), "utf8"),
            ) as MotionDocument;
            motionJson.rigs[0]!.parts[0]!.pictureId = "orphan";
            const nextHash = await motionChecksum(motionJson);
            const nextFile = motionFileName(nextHash);
            await rm(join(brokenFolder, oldFile));
            await writeFile(
              join(brokenFolder, nextFile),
              JSON.stringify(motionJson),
            );
            sceneJson.animation.motion = nextHash;
            sceneJson.animation.pictures = [];
            await writeFile(scenePath, JSON.stringify(sceneJson));
            const manifestPath = join(brokenFolder, "assets/manifest.json");
            const manifestJson = JSON.parse(
              await readFile(manifestPath, "utf8"),
            ) as {
              images: Record<string, { levels: { file: string }[] }>;
            };
            manifestJson.images["orphan"] = {
              levels: [{ file: "images/orphan.png" }],
            };
            await writeFile(manifestPath, JSON.stringify(manifestJson));
            if (variant === "half-file") {
              await writeFile(
                join(brokenFolder, "assets/images/orphan.png"),
                halfBytes,
              );
            }
          }
          const broken =
            mode === "served"
              ? { srv: await client(brokenFolder) }
              : await openBuilt(brokenFolder, `built-${source}-${variant}`);
          try {
            const brokenUrl = broken.srv.resolvedUrls?.local[0];
            if (!brokenUrl)
              throw new Error("Broken folder server did not start.");
            await server.start({ game: brokenFolder, rounds: "win" });
            const warnings = await playBrokenCheck(
              page,
              brokenUrl,
              /scene\/motion-[0-9a-f]{8}\.json/,
              1,
            );
            expect(warnings).toHaveLength(1);
          } finally {
            await broken.srv.close();
          }
        });
      }
    }
  }
});

interface ScreenBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function diffPixelsOutside(
  aPng: Buffer,
  bPng: Buffer,
  excluded: readonly ScreenBox[],
): Promise<number> {
  const [a, b] = await Promise.all([
    sharp(aPng).raw().toBuffer({ resolveWithObject: true }),
    sharp(bPng).raw().toBuffer({ resolveWithObject: true }),
  ]);
  expect([a.info.width, a.info.height]).toEqual([b.info.width, b.info.height]);
  const { width, height, channels } = a.info;
  let different = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let skip = false;
      for (const box of excluded) {
        if (
          x >= box.x &&
          x < box.x + box.width &&
          y >= box.y &&
          y < box.y + box.height
        ) {
          skip = true;
          break;
        }
      }
      if (skip) continue;
      const idx = (y * width + x) * channels;
      if (
        a.data[idx] !== b.data[idx] ||
        a.data[idx + 1] !== b.data[idx + 1] ||
        a.data[idx + 2] !== b.data[idx + 2]
      ) {
        different++;
      }
    }
  }
  return different;
}

async function diffPixelsInside(
  aPng: Buffer,
  bPng: Buffer,
  box: ScreenBox,
): Promise<number> {
  const [a, b] = await Promise.all([
    sharp(aPng).raw().toBuffer({ resolveWithObject: true }),
    sharp(bPng).raw().toBuffer({ resolveWithObject: true }),
  ]);
  const { width, height, channels } = a.info;
  const x0 = Math.max(0, box.x);
  const y0 = Math.max(0, box.y);
  const x1 = Math.min(width, box.x + box.width);
  const y1 = Math.min(height, box.y + box.height);
  let different = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * channels;
      if (
        a.data[idx] !== b.data[idx] ||
        a.data[idx + 1] !== b.data[idx + 1] ||
        a.data[idx + 2] !== b.data[idx + 2]
      ) {
        different++;
      }
    }
  }
  return different;
}

function screenBoxFromSprites(
  layout: Pick<ReturnType<typeof readScene>, "elementSprites">,
  fit: ReturnType<typeof fitScene>,
  prefix: string,
  pad = 4,
): ScreenBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [id, sprite] of layout.elementSprites) {
    if (!id.startsWith(prefix)) continue;
    for (const cx of [0, sprite.size.width]) {
      for (const cy of [0, sprite.size.height]) {
        const pt = transformPoint(sprite.transform, { x: cx, y: cy });
        const sx = fit.x + pt.x * fit.scale;
        const sy = fit.y + pt.y * fit.scale;
        if (sx < minX) minX = sx;
        if (sy < minY) minY = sy;
        if (sx > maxX) maxX = sx;
        if (sy > maxY) maxY = sy;
      }
    }
  }
  return {
    x: Math.floor(minX - pad),
    y: Math.floor(minY - pad),
    width: Math.ceil(maxX - minX + pad * 2),
    height: Math.ceil(maxY - minY + pad * 2),
  };
}

test.describe("quiet rounds in the browser", () => {
  test.use({ deviceScaleFactor: 1 });

  async function prepareQuietCase(
    gameName: "pocket-lines" | "sample-six",
    layoutName: "landscape" | "portrait",
    viewport: { readonly width: number; readonly height: number },
    asDelivered = false,
  ) {
    const folder = await copy(gameName);
    // These rounds are about the plain box, which Sample Six no longer shows by itself.
    if (gameName === "sample-six" && !asDelivered) await boxesLook(folder);
    const manifest = JSON.parse(
      await readFile(join(folder, "assets/manifest.json"), "utf8"),
    ) as { sounds: Record<string, { seconds: number }> };
    const sceneDoc = BuiltScene.parse(
      JSON.parse(await readFile(join(folder, "scene/scene.json"), "utf8")),
    );
    const loadedScene = readScene(sceneDoc);
    const sceneLayout =
      layoutName === "portrait" && loadedScene.portrait
        ? loadedScene.portrait
        : loadedScene;
    const fit = fitScene(viewport, sceneLayout.size, sceneLayout.safeArea);

    let quietRoundName = "line-win";
    let quietCells: [number, number][] = [];
    let quietTotal: string;
    if (gameName === "pocket-lines") {
      quietRoundName = "quiet-win";
      const winJson = JSON.parse(
        await readFile(join(folder, "math/rounds/win.json"), "utf8"),
      ) as {
        wager: string;
        total: string;
        events: {
          delta: string;
          runningTotal: string;
          payload: Record<string, unknown>;
        }[];
      };
      const target = winJson.wager;
      quietTotal = target;
      const single = {
        ...winJson,
        total: target,
        events: winJson.events
          .flatMap((e) => {
            if (e.payload["kind"] === "win-rules-evaluated") {
              const candidates = (
                e.payload["candidates"] as Record<string, unknown>[]
              ).slice(0, 1);
              candidates[0] = {
                ...candidates[0],
                amount: target,
                base: target,
                disposition: "accepted",
              };
              quietCells = uniqueCells(
                candidates[0]["positions"] as [number, number][],
              );
              return [{ ...e, payload: { ...e.payload, candidates } }];
            }
            if (e.payload["kind"] === "award-applied") {
              if (e.payload["id"] !== "win-0") return [];
              return [
                {
                  ...e,
                  delta: target,
                  runningTotal: target,
                  payload: { ...e.payload, requested: target },
                },
              ];
            }
            if (e.payload["kind"] === "round-completed") {
              return [{ ...e, runningTotal: target }];
            }
            return [e];
          })
          .map((e, i) => ({ ...e, sequence: i })),
      };
      await writeFile(
        join(folder, "math/rounds/quiet-win.json"),
        JSON.stringify(single),
      );
    } else {
      const lineWin = JSON.parse(
        await readFile(join(folder, "math/rounds/line-win.json"), "utf8"),
      ) as {
        total: string;
        events: {
          payload: {
            kind: string;
            candidates?: {
              disposition: string;
              positions: [number, number][];
            }[];
          };
        }[];
      };
      quietTotal = lineWin.total;
      const evalEv = lineWin.events.find(
        (e) => e.payload.kind === "win-rules-evaluated",
      );
      quietCells = uniqueCells(
        (evalEv?.payload.candidates ?? [])
          .filter((c) => c.disposition === "accepted")
          .flatMap((c) => c.positions),
      );
    }
    expect(quietCells.length).toBeGreaterThan(0);

    const cellBoxOnScreen = (
      cell: (typeof sceneLayout.cells)[number],
      pad = 6,
    ): ScreenBox => {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const cx of [0, cell.size.width]) {
        for (const cy of [0, cell.size.height]) {
          const pt = transformPoint(cell.transform, { x: cx, y: cy });
          const sx = fit.x + pt.x * fit.scale;
          const sy = fit.y + pt.y * fit.scale;
          if (sx < minX) minX = sx;
          if (sy < minY) minY = sy;
          if (sx > maxX) maxX = sx;
          if (sy > maxY) maxY = sy;
        }
      }
      return {
        x: Math.floor(minX - pad),
        y: Math.floor(minY - pad),
        width: Math.ceil(maxX - minX + pad * 2),
        height: Math.ceil(maxY - minY + pad * 2),
      };
    };
    const allCellBoxes = sceneLayout.cells.map((c) => cellBoxOnScreen(c, 6));
    const openingBox: ScreenBox = {
      x: Math.min(...allCellBoxes.map((b) => b.x)),
      y: Math.min(...allCellBoxes.map((b) => b.y)),
      width:
        Math.max(...allCellBoxes.map((b) => b.x + b.width)) -
        Math.min(...allCellBoxes.map((b) => b.x)),
      height:
        Math.max(...allCellBoxes.map((b) => b.y + b.height)) -
        Math.min(...allCellBoxes.map((b) => b.y)),
    };
    const winningCellBoxes: ScreenBox[] = quietCells.map(([reel, row]) => {
      const cell = sceneLayout.cells[row * sceneLayout.grid.columns + reel];
      if (!cell) throw new Error(`Missing cell ${reel},${row}`);
      return cellBoxOnScreen(cell, 6);
    });
    return {
      folder,
      manifest,
      quietRoundName,
      quietTotal,
      openingBox,
      winningCellBoxes,
      winBox: screenBoxFromSprites(sceneLayout, fit, "win-value"),
      balanceBox: screenBoxFromSprites(sceneLayout, fit, "balance-value"),
      spinBox: screenBoxFromSprites(sceneLayout, fit, "spin-button"),
      betMinusBox: screenBoxFromSprites(sceneLayout, fit, "bet-minus"),
      betPlusBox: screenBoxFromSprites(sceneLayout, fit, "bet-plus"),
    };
  }

  async function openQuietPage(
    page: Page,
    folder: string,
    rounds: string,
    viewport: { readonly width: number; readonly height: number },
    recordAudio: boolean,
  ) {
    const dev = await client(folder);
    const address = dev.resolvedUrls?.local[0];
    if (!address) {
      await dev.close();
      throw new Error("The client did not start.");
    }
    if (recordAudio) await listenToSpeakers(page);
    await page.setViewportSize(viewport);
    await page.clock.install();
    await server.start({ game: folder, rounds });
    await page.route(/\/src\/open-game\.ts(?:\?|$)/, async (route) => {
      const response = await route.fetch();
      const source = await response.text();
      const anchor = "input.running.listen(";
      expect(source).toContain(anchor);
      await route.fulfill({
        response,
        body: source.replace(
          anchor,
          "window.readModel = (f) => graph.model.reader.read(f); window.snapStage = () => stage.running.snap(); " +
            anchor,
        ),
      });
    });
    // Counts the reels that have landed, for a test that waits for them.
    await page.route(
      /\/reels\/frontend\/src\/index\.ts(?:\?|$)/,
      async (route) => {
        const response = await route.fetch();
        const source = await response.text();
        const anchor = 'announce("reelLanded"';
        expect(source).toContain(anchor);
        await route.fulfill({
          response,
          body: source.replace(
            anchor,
            "(window.landed = (window.landed ?? 0) + 1), " + anchor,
          ),
        });
      },
    );
    const landed = () =>
      page.evaluate(() => Number(Reflect.get(window, "landed") ?? 0));
    const readModel = (field: string) =>
      page.evaluate(
        (f) => (Reflect.get(window, "readModel") as (k: string) => unknown)(f),
        field,
      );
    const align = () => alignBreathing(page);
    const ready = session(page);
    await page.goto(address);
    await ready;
    const up = page.getByRole("button", { name: "Raise the bet" });
    await expect(up).toBeEnabled();
    await holdTime(page);
    return {
      dev,
      landed,
      readModel,
      alignBreathing: align,
      up,
      canvas: page.locator("canvas"),
    };
  }

  async function advanceToReelsRest(
    page: Page,
    readModel: (field: string) => Promise<unknown>,
  ) {
    // Run the bulk of the spin in large steps, then step 16 ms only into win-rules-evaluated (cursor 8).
    if ((Number(await readModel("round.cursor")) || 0) < 8) {
      await page.clock.runFor(1800);
    }
    for (let i = 0; i < 120; i++) {
      const cursor = Number(await readModel("round.cursor")) || 0;
      if (cursor >= 8) return;
      await page.clock.runFor(cursor < 7 ? 64 : 16);
    }
    expect(Number(await readModel("round.cursor")) || 0).toBeGreaterThanOrEqual(
      8,
    );
  }

  // With `amount` a small return differs from a loss on the same grid only by the amount and
  // the balance, picture by picture.
  for (const [returns, total, amount, style, layoutName, viewport] of [
    [
      "exactly the bet",
      1_000_000n,
      "100",
      "boxes",
      "landscape",
      { width: 640, height: 360 },
    ],
    [
      "half the bet",
      500_000n,
      "50",
      "symbols",
      "portrait",
      { width: 390, height: 844 },
    ],
  ] as const) {
    test(`a return of ${returns} with wins.quiet amount looks like a loss with ${style} in ${layoutName}`, async ({
      page,
    }) => {
      const setup = await prepareQuietCase("sample-six", layoutName, viewport);
      const gamePath = join(setup.folder, "game.json");
      const game = JSON.parse(await readFile(gamePath, "utf8")) as {
        frontend: {
          children: {
            winPresentation: { settings: Record<string, unknown> };
          };
        };
      };
      const { settings } = game.frontend.children.winPresentation;
      settings["highlight.quiet"] = "amount";
      settings["highlight.style"] = style;
      await writeFile(gamePath, JSON.stringify(game, null, 2));
      const rounds = join(setup.folder, "math/rounds");
      const paid = scaleRound(
        mustPass(
          "The line win",
          checkRecordedRound(
            JSON.parse(await readFile(join(rounds, "line-win.json"), "utf8")),
          ),
        ),
        total,
        100n,
      );
      await writeFile(join(rounds, "paid.json"), JSON.stringify(paid));
      await writeFile(
        join(rounds, "same-loss.json"),
        JSON.stringify(makeLossFrom(paid)),
      );

      const { dev, readModel, alignBreathing, up, canvas } =
        await openQuietPage(
          page,
          setup.folder,
          "same-loss,paid,paid,same-loss",
          viewport,
          false,
        );
      try {
        /** Pictures of a round from when its reels rest until 2 s after. */
        const play = async () => {
          await alignBreathing();
          await startRound(page);
          await advanceToReelsRest(page, readModel);
          const pictures: Buffer[] = [];
          let at = 0;
          for (const next of [0, 16, 320, 600, 1200, 2000]) {
            if (next > at) await page.clock.runFor(next - at);
            at = next;
            pictures.push(await canvas.screenshot());
            if (next === 16) {
              // The count is over and the next spin is free.
              await expect(up).toBeEnabled();
            }
          }
          return pictures;
        };
        const loss = await play();
        const quiet = await play();
        expect(await readModel("shown.win")).toBe(amount);
        expect(await readModel("shown.balance")).toBe(
          await readModel("settled.balance"),
        );

        const changing = [setup.winBox, setup.balanceBox];
        for (const [index, picture] of quiet.entries()) {
          const other = loss[index]!;
          // Neither is empty or black, or the two would agree for nothing.
          for (const side of [picture, other]) {
            const { channels } = await sharp(side).stats();
            expect(
              Math.max(...channels.map(({ stdev }) => stdev)),
            ).toBeGreaterThan(20);
          }
          expect(
            await diffPixelsOutside(picture, other, changing),
            `picture ${index} differs from the losing round outside the amount and the balance`,
          ).toBe(0);
        }
        expect(
          await diffPixelsInside(quiet.at(-1)!, loss.at(-1)!, setup.winBox),
          "the amount is shown",
        ).toBeGreaterThan(20);
        if (style === "boxes") {
          // A press as soon as the count is over starts the next round.
          await alignBreathing();
          await startRound(page);
          await advanceToReelsRest(page, readModel);
          await page.clock.runFor(16);
          await expect(up).toBeEnabled();
          await startRound(page);
          await expect(up).toBeDisabled();
        }
      } finally {
        await dev.close();
      }
    });
  }

  // A reel that opens into its tall picture, in a return that is no win.
  for (const [style, layoutName, viewport] of [
    ["boxes", "landscape", { width: 640, height: 360 }],
    ["symbols", "portrait", { width: 390, height: 844 }],
  ] as const) {
    test(`an opening in a return at the bet stays plain with wins.quiet amount and ${style} in ${layoutName}`, async ({
      page,
    }) => {
      const folder = await copy("opening-six");
      await shortStops(folder);
      const gamePath = join(folder, "game.json");
      const game = JSON.parse(await readFile(gamePath, "utf8")) as {
        frontend: {
          children: {
            winPresentation: { settings: Record<string, unknown> };
          };
        };
      };
      const { settings } = game.frontend.children.winPresentation;
      settings["highlight.quiet"] = "amount";
      settings["highlight.style"] = style;
      await writeFile(gamePath, JSON.stringify(game, null, 2));
      const rounds = join(folder, "math/rounds");
      const paid = mustPass(
        "The return at the bet",
        checkRecordedRound(
          JSON.parse(await readFile(join(rounds, "just-the-bet.json"), "utf8")),
        ),
      );
      await writeFile(
        join(rounds, "same-loss.json"),
        JSON.stringify(makeLossFrom(paid)),
      );
      const scene = readScene(
        BuiltScene.parse(
          JSON.parse(await readFile(join(folder, "scene/scene.json"), "utf8")),
        ),
      );
      const layout =
        layoutName === "portrait" && scene.portrait ? scene.portrait : scene;
      const fit = fitScene(viewport, layout.size, layout.safeArea);
      // With room around them: an amount is written past its own element.
      const changing = [
        screenBoxFromSprites(layout, fit, "win-value", 16),
        screenBoxFromSprites(layout, fit, "balance-value", 16),
      ];

      const { dev, landed, readModel, alignBreathing, up, canvas } =
        await openQuietPage(
          page,
          folder,
          "same-loss,same-loss,just-the-bet,just-the-bet",
          viewport,
          false,
        );
      try {
        /** Pictures from when the reels rest, before the reel opens, until 2 s after. */
        const play = async () => {
          await alignBreathing();
          const before = await landed();
          await startRound(page);
          const pictures: Buffer[] = [];
          const free: boolean[] = [];
          await page.clock.runFor(800);
          let at = 800;
          for (; (await landed()) < before + 5 && at < 960; at += 16) {
            await page.clock.runFor(16);
          }
          expect((await landed()) - before, "every reel has landed").toBe(5);
          for (const next of [at + 16, 1000, 1100, 1250, 1450, 2000, 3400]) {
            await page.clock.runFor(next - at);
            at = next;
            free.push(await up.isEnabled());
            pictures.push(await canvas.screenshot());
          }
          await expect(up).toBeEnabled();
          return { pictures, free };
        };
        // One round first, so that both compared ones start from an open reel.
        await startRound(page);
        await page.clock.runFor(3400);
        await expect(up).toBeEnabled();
        const loss = await play();
        const quiet = await play();
        expect(await readModel("shown.win")).not.toBe("0");
        // The next spin is free at the same moments as after a loss.
        expect(quiet.free).toEqual(loss.free);
        for (const [index, picture] of quiet.pictures.entries()) {
          const other = loss.pictures[index]!;
          for (const side of [picture, other]) {
            const { channels } = await sharp(side).stats();
            expect(
              Math.max(...channels.map(({ stdev }) => stdev)),
            ).toBeGreaterThan(20);
          }
          expect(
            await diffPixelsOutside(picture, other, changing),
            `picture ${index} differs from the losing round outside the amount and the balance`,
          ).toBe(0);
        }
        await startRound(page);
      } finally {
        await dev.close();
      }
    });
  }

  test("sample-six shows the amount of a quiet return with the result and keeps it until the next spin", async ({
    page,
  }) => {
    const viewport = { width: 640, height: 360 };
    const setup = await prepareQuietCase(
      "sample-six",
      "landscape",
      viewport,
      true,
    );
    const { dev, readModel, up } = await openQuietPage(
      page,
      setup.folder,
      `${setup.quietRoundName},loss`,
      viewport,
      true,
    );
    try {
      const stops = async () =>
        (await soundsInOrder(page, setup.manifest.sounds)).filter(
          (id) => id === "reel-stop",
        ).length;
      await startRound(page);
      let lastStop: number | undefined;
      let shown: number | undefined;
      for (let at = 10; at <= 8000 && shown === undefined; at += 10) {
        await page.clock.runFor(10);
        if (lastStop === undefined && (await stops()) >= 5) lastStop = at;
        if ((await readModel("shown.win")) !== "0") shown = at;
      }
      if (lastStop === undefined || shown === undefined) {
        throw new Error("The round did not come to its amount.");
      }
      // The result comes 170 ms after the last reel stops, once the reel has knocked and stands.
      expect(shown - lastStop).toBeGreaterThanOrEqual(160);
      expect(shown - lastStop).toBeLessThanOrEqual(200);
      expect(await readModel("shown.win")).toBe("100");
      await expect(up).toBeEnabled();
      await page.clock.runFor(5000);
      expect(await readModel("shown.win")).toBe("100");
      await startRound(page);
      await page.clock.runFor(32);
      expect(await readModel("shown.win")).toBe("0");
    } finally {
      await dev.close();
    }
  });

  for (const [gameName, layoutName, viewport] of [
    ["pocket-lines", "landscape", { width: 640, height: 360 }],
    ["pocket-lines", "portrait", { width: 390, height: 844 }],
    ["sample-six", "landscape", { width: 640, height: 360 }],
    ["sample-six", "portrait", { width: 390, height: 844 }],
  ] as const) {
    test(`${gameName} plays a quiet round in ${layoutName} and matches loss after clear`, async ({
      page,
    }) => {
      const setup = await prepareQuietCase(gameName, layoutName, viewport);
      const { dev, readModel, alignBreathing, up, canvas } =
        await openQuietPage(
          page,
          setup.folder,
          `loss,${setup.quietRoundName}`,
          viewport,
          true,
        );
      try {
        // 1. Losing round: capture spinning (disabled buttons, empty win) and calm settled frame.
        await alignBreathing();
        await startRound(page);
        await expect(up).toBeDisabled();
        expect(await readModel("shown.win")).toBe("0");
        const lossSpinning = await canvas.screenshot();
        await page.clock.runFor(3_000);
        await expect(up).toBeEnabled();
        await alignBreathing();
        const lossSettled = await canvas.screenshot();
        expect(server.closed().map(({ as, total }) => [as, total])).toEqual([
          ["settled", "0"],
        ]);

        // 2. Quiet round (1x bet): start from aligned breathing moment, step through 600 ms plain box.
        const soundsBeforeQuiet = (
          await soundsInOrder(page, setup.manifest.sounds)
        ).length;
        await alignBreathing();
        const quietAlignedAt = await page.evaluate(() => Date.now());
        await startRound(page);
        await expect(up).toBeDisabled();
        await advanceToReelsRest(page, readModel);
        expect(await readModel("settled.celebrates")).toBe(false);
        expect(await readModel("settled.win")).toBe("100");
        expect(await readModel("shown.win")).toBe("0");
        const quietAtReelsRest = await canvas.screenshot();

        await page.clock.runFor(320);
        await expect(up).toBeDisabled();
        expect(await readModel("shown.win")).toBe("0");
        const midAOffset =
          (await page.evaluate(() => Date.now())) - quietAlignedAt;
        const quietMidBoxA = await canvas.screenshot();

        await page.clock.runFor(160);
        await expect(up).toBeDisabled();
        expect(await readModel("shown.win")).toBe("0");
        const quietMidBoxB = await canvas.screenshot();

        await page.clock.runFor(80);
        await expect(up).toBeDisabled();
        expect(await readModel("shown.win")).toBe("0");
        const quietBeforeEnd = await canvas.screenshot();

        const winValuesSeen: string[] = [];
        let lastBeforeEndMs = 560;
        let settledAfterRestMs = 0;
        for (let t = 576; t <= 1200; t += 16) {
          await page.clock.runFor(16);
          const readyNow = await up.isEnabled();
          const shownWin = String(await readModel("shown.win"));
          if (!readyNow) {
            expect(
              shownWin,
              `${gameName} ${layoutName} shown.win stays empty before boxes end (t=${t}ms)`,
            ).toBe("0");
            lastBeforeEndMs = t;
          } else {
            if (shownWin !== "0" && winValuesSeen.at(-1) !== shownWin) {
              winValuesSeen.push(shownWin);
            }
            settledAfterRestMs = t;
            break;
          }
        }
        await expect(up).toBeEnabled();
        expect(lastBeforeEndMs).toBeGreaterThanOrEqual(560);
        expect(settledAfterRestMs).toBeGreaterThanOrEqual(576);
        expect(settledAfterRestMs).toBeLessThanOrEqual(656);
        expect(winValuesSeen).toEqual(["100"]);
        expect(await readModel("shown.balance")).toBe(
          await readModel("settled.balance"),
        );

        expect(
          await diffPixelsInside(quietAtReelsRest, lossSpinning, setup.winBox),
          `${gameName} ${layoutName} win readout empty at reels-rest`,
        ).toBe(0);
        expect(
          await diffPixelsInside(quietBeforeEnd, lossSpinning, setup.winBox),
          `${gameName} ${layoutName} win readout still empty right before boxes end (560 ms)`,
        ).toBe(0);
        expect(
          await diffPixelsInside(quietMidBoxA, quietMidBoxB, setup.openingBox),
          `${gameName} ${layoutName} quiet plain box inside reels is completely still`,
        ).toBe(0);

        const quietSounds = (
          await soundsInOrder(page, setup.manifest.sounds)
        ).slice(soundsBeforeQuiet);
        expect(quietSounds).not.toContain("line-win");
        expect(quietSounds).not.toContain("count-up-tick");
        expect(quietSounds).not.toContain("special-win");
        // Pocket Lines' flourish chimes with the button's click, and answers no quiet round.
        expect(quietSounds).not.toContain("button-click");

        await page.clock.runFor(800);
        await alignBreathing();
        const quietCleared = await canvas.screenshot();
        // Capture calm cleared canvas at the EXACT same breathing offsets as quietMidBoxA and quietMidBoxB.
        await page.clock.runFor(midAOffset % 2800);
        const calmAtMidA = await canvas.screenshot();
        await page.clock.runFor(160);
        const calmAtMidB = await canvas.screenshot();

        for (const [i, cellBox] of setup.winningCellBoxes.entries()) {
          expect(
            await diffPixelsInside(quietMidBoxA, calmAtMidA, cellBox),
            `${gameName} ${layoutName} plain box drawn on winning cell ${i}`,
          ).toBeGreaterThan(20);
        }
        expect(
          await diffPixelsOutside(quietMidBoxA, calmAtMidA, [
            ...setup.winningCellBoxes,
            setup.winBox,
            setup.balanceBox,
            setup.spinBox,
            setup.betMinusBox,
            setup.betPlusBox,
          ]),
          `${gameName} ${layoutName} outside winning cells during plain box (320ms) matches pixel-for-pixel including gardener`,
        ).toBe(0);
        expect(
          await diffPixelsOutside(quietMidBoxB, calmAtMidB, [
            ...setup.winningCellBoxes,
            setup.winBox,
            setup.balanceBox,
            setup.spinBox,
            setup.betMinusBox,
            setup.betPlusBox,
          ]),
          `${gameName} ${layoutName} outside winning cells during plain box (480ms) matches pixel-for-pixel including gardener`,
        ).toBe(0);
        expect(
          await diffPixelsInside(quietCleared, lossSettled, setup.winBox),
          `${gameName} ${layoutName} win readout visibly shows amount`,
        ).toBeGreaterThan(10);
        expect(
          await diffPixelsOutside(quietCleared, lossSettled, [
            setup.openingBox,
            setup.winBox,
            setup.balanceBox,
          ]),
          `${gameName} ${layoutName} quiet after clear vs loss matches pixel-for-pixel including gardener`,
        ).toBe(0);

        expect(server.closed().map(({ as, total }) => [as, total])).toEqual([
          ["settled", "0"],
          ["settled", setup.quietTotal],
        ]);
      } finally {
        await dev.close();
      }
    });

    test(`${gameName} settles a quiet round cleanly across mid-round reload in ${layoutName}`, async ({
      page,
    }) => {
      const setup = await prepareQuietCase(gameName, layoutName, viewport);
      const { dev, readModel, alignBreathing, up, canvas } =
        await openQuietPage(
          page,
          setup.folder,
          `loss,${setup.quietRoundName}`,
          viewport,
          false,
        );
      try {
        // 1. Losing round settled calm picture for pixel comparison after reload.
        await startRound(page);
        await page.clock.runFor(3_000);
        await expect(up).toBeEnabled();
        await alignBreathing();
        const lossSettled = await canvas.screenshot();

        // 2. Quiet round reloaded mid-box: settles plainly with exact amount & balance.
        await startRound(page);
        await expect(up).toBeDisabled();
        await advanceToReelsRest(page, readModel);
        await page.clock.runFor(320);
        await expect(up).toBeDisabled();
        const reloaded = session(page);
        await page.reload();
        await reloaded;
        await expect(up).toBeEnabled();
        await holdTime(page);
        await page.clock.runFor(800);
        await alignBreathing();

        expect(await readModel("settled.celebrates")).toBe(false);
        expect(await readModel("shown.win")).toBe("100");
        expect(await readModel("shown.balance")).toBe(
          await readModel("settled.balance"),
        );
        const quietReloaded = await canvas.screenshot();
        expect(
          await diffPixelsInside(quietReloaded, lossSettled, setup.winBox),
          `${gameName} ${layoutName} reloaded win readout visibly shows amount`,
        ).toBeGreaterThan(10);
        expect(
          await diffPixelsOutside(quietReloaded, lossSettled, [
            setup.openingBox,
            setup.winBox,
            setup.balanceBox,
          ]),
          `${gameName} ${layoutName} after reload vs loss matches pixel-for-pixel including gardener`,
        ).toBe(0);
        expect(server.closed().map(({ as, total }) => [as, total])).toEqual([
          ["settled", "0"],
          ["settled", setup.quietTotal],
        ]);
      } finally {
        await dev.close();
      }
    });
  }
});
