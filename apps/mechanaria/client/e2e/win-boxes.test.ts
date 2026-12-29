import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createSocket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyArchive } from "@emotiona/consumer";
import { expect, test, type Page } from "@playwright/test";
import { mustPass } from "mechanaria-engine-core/contract";
import {
  checkRecordedRound,
  type RecordedRound,
} from "mechanaria-engine-core/wire";
import sharp from "sharp";
import { createServer as vite } from "vite";
import { copyGame, session } from "./game-folder.ts";
import { compare } from "./pictures.ts";
import { createServer } from "./server.ts";
import { holdTime, startRound } from "./time.ts";

const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);

let temp: string;
let serverPort: string;
let server: ReturnType<typeof createServer>;

test.beforeEach(async () => {
  serverPort = await freePort();
  server = createServer(serverPort);
  temp = await mkdtemp(join(tmpdir(), "mechanaria-boxes-"));
});

test.afterEach(async () => {
  await server.end();
  await rm(temp, { recursive: true });
});

async function freePort() {
  const socket = createSocket().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  if (!address || typeof address === "string") throw new Error("No free port.");
  await new Promise((resolve) => socket.close(resolve));
  return String(address.port);
}

async function client(folder: string) {
  const previous = process.env.MECHANARIA_GAME;
  const previousPort = process.env.MECHANARIA_SERVER_PORT;
  process.env.MECHANARIA_GAME = folder;
  process.env.MECHANARIA_SERVER_PORT = serverPort;
  try {
    const dev = await vite({
      configFile,
      cacheDir: join(temp, "vite"),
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

async function findSampleSixRound(
  folder: string,
  pred: (r: RecordedRound) => boolean,
) {
  const bytes = await readFile(join(folder, "math/sample-six.tar"));
  const verified = verifyArchive(bytes);
  if (!verified.ok) throw new Error("Bad archive");
  for (const raw of verified.archive.rounds) {
    const round = mustPass("round", checkRecordedRound(raw));
    if (pred(round)) return round;
  }
  throw new Error("Matching round not found in sample-six.tar");
}

async function setBoxKind(
  folder: string,
  kind: "gilded" | "corners" | "plain",
  strength?: number,
) {
  const gamePath = join(folder, "game.json");
  const game = JSON.parse(await readFile(gamePath, "utf8")) as {
    frontend: {
      children: {
        winPresentation: { settings: Record<string, unknown> };
      };
    };
  };
  game.frontend.children.winPresentation.settings["highlight.kind"] = kind;
  if (strength !== undefined) {
    game.frontend.children.winPresentation.settings["highlight.strength"] =
      strength;
  }
  await writeFile(gamePath, JSON.stringify(game, null, 2));
}

async function openGame(page: Page, folder: string, roundName: string) {
  await server.start({ game: folder, rounds: roundName });
  const dev = await client(folder);
  const ready = session(page);
  await page.goto(dev.resolvedUrls!.local[0]!);
  await ready;
  await expect(
    page.getByRole("button", { name: "Spin", exact: true }),
  ).toBeEnabled();
  return dev;
}

// At 640x360, reel 4 row 1 (purple paper symbol, no gold) sits strictly inside (382, 113, 42x46) between the reel dividers.
const cell4Row1 = { x: 382, y: 113, width: 42, height: 46 };

async function boxGoldOverBaseline(
  shot: Buffer,
  baseRaw: { data: Buffer; channels: number },
) {
  const { data, info } = await sharp(shot)
    .raw()
    .toBuffer({ resolveWithObject: true });
  let gold = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    const dr = data[i]! - baseRaw.data[i]!;
    const dg = data[i + 1]! - baseRaw.data[i + 1]!;
    const db = data[i + 2]! - baseRaw.data[i + 2]!;
    // Continuous warm-gold excess over the box-free baseline cell (linear with opacity, no cutoff).
    gold += Math.max(0, dr + dg - db);
  }
  return gold;
}

async function testCellArrival(
  page: Page,
  kind: "gilded" | "corners",
  subName: string,
) {
  const sub = join(temp, subName);
  await mkdir(sub, { recursive: true });
  const folder = await copyGame(sub, "sample-six");
  // strength 0.01 keeps pulse, runningLight, and sheen negligible while preserving full 560 ms arrival and 700 ms leaving.
  await setBoxKind(folder, kind, 0.01);
  const bigRound = await findSampleSixRound(
    folder,
    (r) => Number(r.total) / Number(r.wager) >= 8,
  );
  await writeFile(
    join(folder, "math/rounds/big.json"),
    JSON.stringify(bigRound),
  );

  await page.setViewportSize({ width: 640, height: 360 });
  await page.clock.install();
  const dev = await openGame(page, folder, "big");
  try {
    await holdTime(page);
    await startRound(page);

    // Reel 4 starts arriving at spinEnd (~1100 ms) + 4 * 110 = ~1540 ms and settles 560 ms later (~2100 ms).
    await page.clock.runFor(1480);
    const baseShot = await page.screenshot({ clip: cell4Row1 });
    const baseParsed = await sharp(baseShot)
      .raw()
      .toBuffer({ resolveWithObject: true });
    const baseRaw = {
      data: baseParsed.data,
      channels: baseParsed.info.channels,
    };
    const beforeStart = await boxGoldOverBaseline(baseShot, baseRaw);
    expect(beforeStart).toBe(0);

    const samples: number[] = [];
    for (let t = 1496; t <= 2200; t += 16) {
      await page.clock.runFor(16);
      const shot = await page.screenshot({ clip: cell4Row1 });
      samples.push(await boxGoldOverBaseline(shot, baseRaw));
    }
    const settled = samples[samples.length - 1]!;
    expect(settled).toBeGreaterThan(1000);
    // Early frames (~1560 ms) are clearly below the settled box (fails if arrival time is 0).
    expect(samples[4]!).toBeLessThan(settled * 0.5);

    // Steepest slope of ease-out cubic 1 - (1 - u)^3 is 3 at u = 0 -> max 16 ms step = 3 * (16 / 560) of settled.
    const maxStep = Math.ceil(settled * 3 * (16 / 560) * 1.5);
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]! - samples[i - 1]!).toBeLessThanOrEqual(maxStep);
    }
  } finally {
    await dev.close();
  }
}

async function testCellLeaving(
  page: Page,
  kind: "gilded" | "corners",
  subName: string,
) {
  const sub = join(temp, subName);
  await mkdir(sub, { recursive: true });
  const folder = await copyGame(sub, "sample-six");
  // strength 0.01 keeps pulse, runningLight, and sheen negligible while preserving full 560 ms arrival and 700 ms leaving.
  await setBoxKind(folder, kind, 0.01);
  const bigRound = await findSampleSixRound(
    folder,
    (r) => Number(r.total) / Number(r.wager) >= 8,
  );
  await writeFile(
    join(folder, "math/rounds/big.json"),
    JSON.stringify(bigRound),
  );

  await page.setViewportSize({ width: 640, height: 360 });
  await page.clock.install();
  const dev = await openGame(page, folder, "big");
  try {
    await holdTime(page);
    await startRound(page);

    // Leaving starts at round-completed (~3800 ms) and lasts 700 ms down to 0 (~4500 ms).
    await page.clock.runFor(3780);
    const shots: Buffer[] = [await page.screenshot({ clip: cell4Row1 })];
    for (let elapsed = 16; elapsed <= 768; elapsed += 16) {
      await page.clock.runFor(16);
      shots.push(await page.screenshot({ clip: cell4Row1 }));
    }
    const afterLeaveParsed = await sharp(shots[shots.length - 1])
      .raw()
      .toBuffer({ resolveWithObject: true });
    const afterLeaveRaw = {
      data: afterLeaveParsed.data,
      channels: afterLeaveParsed.info.channels,
    };
    const samples = await Promise.all(
      shots.map((shot) => boxGoldOverBaseline(shot, afterLeaveRaw)),
    );
    const settled = samples[0]!;
    expect(settled).toBeGreaterThan(1000);
    expect(samples[samples.length - 1]!).toBe(0);
    // Mid-leaving still visible (fails if leaving time is 0).
    expect(samples[Math.floor(samples.length / 2)]!).toBeGreaterThan(
      settled * 0.15,
    );

    // Steepest slope of smoothstep u^2 * (3 - 2u) is 1.5 at u = 0.5 -> max 16 ms drop = 1.5 * (16 / 700) of settled (x3 for concurrent dark sheet fade, 5% widening, and pulse).
    const maxDrop = Math.ceil(settled * 1.5 * (16 / 700) * 3);
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i - 1]! - samples[i]!).toBeLessThanOrEqual(maxDrop);
    }
  } finally {
    await dev.close();
  }
}

test("gilded one-cell arrival follows 560 ms ease-out curve from 0 to settled", async ({
  page,
}) => {
  await testCellArrival(page, "gilded", "gilded-arrival");
});

test("gilded one-cell leaving follows 700 ms smooth curve down to 0", async ({
  page,
}) => {
  await testCellLeaving(page, "gilded", "gilded-leaving");
});

test("corners one-cell arrival follows 560 ms ease-out curve from 0 to settled", async ({
  page,
}) => {
  await testCellArrival(page, "corners", "corners-arrival");
});

test("corners one-cell leaving follows 700 ms smooth curve down to 0", async ({
  page,
}) => {
  await testCellLeaving(page, "corners", "corners-leaving");
});

test("gilded keeps boxes moving after a turn to 390px portrait and ends on skip", async ({
  page,
}) => {
  const folder = await copyGame(temp, "sample-six");
  const bigRound = await findSampleSixRound(
    folder,
    (r) => Number(r.total) / Number(r.wager) >= 8,
  );
  await writeFile(
    join(folder, "math/rounds/big.json"),
    JSON.stringify(bigRound),
  );

  await page.setViewportSize({ width: 640, height: 360 });
  await page.clock.install();
  const dev = await openGame(page, folder, "big");
  try {
    await holdTime(page);
    await startRound(page);
    await page.clock.runFor(1960);

    // Check 390x844 portrait layout keeps boxes visible and moving after a turn during the count.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.runFor(50);
    const portraitA = await page.screenshot({
      clip: { x: 0, y: 200, width: 390, height: 240 },
    });
    await page.clock.runFor(150);
    const portraitB = await page.screenshot({
      clip: { x: 0, y: 200, width: 390, height: 240 },
    });
    const turnMoveDiff = await compare(page, portraitB, portraitA, {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    });
    // Over 150 ms in 390x844 portrait, the running light advances along the box perimeter (> 200 px change vs 0 if frozen).
    expect(turnMoveDiff.different).toBeGreaterThan(200);

    // Skip/press ends win immediately.
    await page.keyboard.press("Space");
    await page.clock.runFor(100);
    await expect(
      page.getByRole("button", { name: "Raise the bet", exact: true }),
    ).toBeEnabled();
  } finally {
    await dev.close();
  }
});

// At 640x360, the win amount box sits inside (350, 275, 200x85); everything outside must stay pixel-identical.
const winAmountBox = { x: 350, y: 275, width: 200, height: 85 };

async function assertStillDuringCount(
  page: Page,
  kind: "gilded" | "corners",
  subName: string,
  strength?: number,
) {
  const sub = join(temp, subName);
  await mkdir(sub, { recursive: true });
  const folder = await copyGame(sub, "sample-six");
  await setBoxKind(folder, kind, strength);
  const bigRound = await findSampleSixRound(
    folder,
    (r) => Number(r.total) / Number(r.wager) >= 8,
  );
  await writeFile(
    join(folder, "math/rounds/big.json"),
    JSON.stringify(bigRound),
  );

  await page.setViewportSize({ width: 640, height: 360 });
  const dev = await openGame(page, folder, "big");
  try {
    await holdTime(page);
    await startRound(page);
    await page.clock.runFor(2200);
    const a = await page.locator("canvas").screenshot();
    await page.clock.runFor(200);
    const b = await page.locator("canvas").screenshot();
    const diff = await compare(page, b, a, winAmountBox);
    expect(diff.different).toBe(0);
  } finally {
    await dev.close();
    await server.end();
    server = createServer(serverPort);
  }
}

test("gilded and corners reducedMotion hold boxes and glow still with 0 different pixels outside win amount", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install();
  await assertStillDuringCount(page, "gilded", "reduced-gilded");
  await assertStillDuringCount(page, "corners", "reduced-corners");
});

test("gilded and corners strength 0 hold boxes and glow still with 0 different pixels outside win amount", async ({
  page,
}) => {
  await page.clock.install();
  await assertStillDuringCount(page, "gilded", "strength0-gilded", 0);
  await assertStillDuringCount(page, "corners", "strength0-corners", 0);
});

test("gilded vs plain under 4x CPU slowdown, and zero per-frame texture uploads once boxes stand", async ({
  page,
}) => {
  const measureKind = async (kind: "gilded" | "plain", name: string) => {
    const sub = join(temp, name);
    await mkdir(sub, { recursive: true });
    const folder = await copyGame(sub, "sample-six");
    await setBoxKind(folder, kind);
    const bigRound = await findSampleSixRound(
      folder,
      (r) => Number(r.total) / Number(r.wager) >= 8,
    );
    await writeFile(
      join(folder, "math/rounds/big.json"),
      JSON.stringify(bigRound),
    );

    await page.setViewportSize({ width: 640, height: 360 });
    const cdp = await page.context().newCDPSession(page);
    const dev = await openGame(page, folder, "big");
    try {
      await page.evaluate(() => {
        const g = globalThis as {
          __mechanariaBoxStats?: {
            stampsCreated: number;
            dynamicUploads: number;
            nodes: number;
          };
        };
        g.__mechanariaBoxStats = {
          stampsCreated: 0,
          dynamicUploads: 0,
          nodes: 0,
        };
      });
      await startRound(page);
      if (kind !== "plain") {
        await page.waitForFunction(() => {
          const g = globalThis as {
            __mechanariaBoxStats?: { stampsCreated: number };
          };
          return (g.__mechanariaBoxStats?.stampsCreated ?? 0) >= 2;
        });
        await page.waitForTimeout(450);
      } else {
        await page.waitForTimeout(1300);
      }
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
      await page.evaluate(() => {
        const g = globalThis as {
          __mechanariaBoxStats?: {
            stampsCreated: number;
            dynamicUploads: number;
            nodes: number;
          };
        };
        const s = g.__mechanariaBoxStats!;
        s.stampsCreated = 0;
        s.dynamicUploads = 0;
      });
      const result = await page.evaluate(
        () =>
          new Promise<{
            fps: number;
            stats: {
              stampsCreated: number;
              dynamicUploads: number;
              nodes: number;
            };
            nodeSamples: number[];
          }>((resolve) => {
            let frames = 0;
            const nodeSamples: number[] = [];
            const start = performance.now();
            const step = (now: number) => {
              frames++;
              const g = globalThis as {
                __mechanariaBoxStats?: {
                  stampsCreated: number;
                  dynamicUploads: number;
                  nodes: number;
                };
              };
              const s = g.__mechanariaBoxStats!;
              nodeSamples.push(s.nodes);
              if (now - start >= 600) {
                resolve({
                  fps: (frames * 1000) / (now - start),
                  stats: { ...s },
                  nodeSamples,
                });
                return;
              }
              requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
          }),
      );
      return result;
    } finally {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      await dev.close();
      await server.end();
      server = createServer(serverPort);
    }
  };

  const gilded = await measureKind("gilded", "sample-six-gilded-perf");
  const plain = await measureKind("plain", "sample-six-plain-perf");
  console.log(
    "4x CPU FPS gilded:",
    gilded.fps,
    "plain:",
    plain.fps,
    "stats:",
    gilded.stats,
  );
  expect(gilded.stats.stampsCreated).toBe(0);
  expect(gilded.stats.dynamicUploads).toBe(0);
  expect(new Set(gilded.nodeSamples).size).toBe(1);
  expect(gilded.fps).toBeGreaterThanOrEqual(plain.fps * 0.7);
});

async function setupBigAndLoss(folder: string) {
  const bigRound = await findSampleSixRound(
    folder,
    (r) => Number(r.total) / Number(r.wager) >= 8,
  );
  const lossRound = await findSampleSixRound(
    folder,
    (r) => Number(r.total) === 0,
  );
  await writeFile(
    join(folder, "math/rounds/big.json"),
    JSON.stringify(bigRound),
  );
  await writeFile(
    join(folder, "math/rounds/loss.json"),
    JSON.stringify(lossRound),
  );
}

const smallReelBox = { x: 175, y: 70, width: 250, height: 135 };
const zeroRect = { x: 0, y: 0, width: 0, height: 0 };

test("gilded reel windows match pre-win pixels after natural leaving", async ({
  page,
}) => {
  const folder = await copyGame(temp, "sample-six");
  await setupBigAndLoss(folder);
  await page.setViewportSize({ width: 640, height: 360 });
  await page.clock.install();
  await server.start({ game: folder, rounds: "loss,big,loss" });
  const dev = await client(folder);
  const ready = session(page);
  await page.goto(dev.resolvedUrls!.local[0]!);
  await ready;
  await expect(
    page.getByRole("button", { name: "Raise the bet", exact: true }),
  ).toBeEnabled();
  try {
    await holdTime(page);
    const snapRegion = () => page.screenshot({ clip: smallReelBox });

    await startRound(page);
    await page.clock.runFor(1600);
    const preWinLoss = await snapRegion();

    await startRound(page);
    await page.clock.runFor(1600 + 2700 + 1200);
    await startRound(page);
    await page.clock.runFor(1600);
    const afterLeave = await snapRegion();
    const leaveDiff = await compare(page, afterLeave, preWinLoss, zeroRect);
    expect(leaveDiff.different).toBe(0);
  } finally {
    await dev.close();
  }
});

test("gilded reel windows match pre-win pixels after mid-win skip", async ({
  page,
}) => {
  const folder = await copyGame(temp, "sample-six");
  await setupBigAndLoss(folder);
  await page.setViewportSize({ width: 640, height: 360 });
  await page.clock.install();
  await server.start({ game: folder, rounds: "loss,big,loss" });
  const dev = await client(folder);
  const ready = session(page);
  await page.goto(dev.resolvedUrls!.local[0]!);
  await ready;
  await expect(
    page.getByRole("button", { name: "Raise the bet", exact: true }),
  ).toBeEnabled();
  try {
    await holdTime(page);
    const snapRegion = () => page.screenshot({ clip: smallReelBox });

    await startRound(page);
    await page.clock.runFor(1600);
    const preWinLoss = await snapRegion();

    await startRound(page);
    await page.clock.runFor(1800);
    await page.keyboard.press("Space");
    await page.clock.runFor(100);
    await startRound(page);
    await page.clock.runFor(1600);
    const afterSkip = await snapRegion();
    const skipDiff = await compare(page, afterSkip, preWinLoss, zeroRect);
    expect(skipDiff.different).toBe(0);
  } finally {
    await dev.close();
  }
});

test("gilded does not bring back a leaving big win on next spin 200ms later and jump to step 1", async ({
  page,
}) => {
  const folder = await copyGame(temp, "sample-six");
  await setupBigAndLoss(folder);
  await page.setViewportSize({ width: 640, height: 360 });
  await page.clock.install();
  await server.start({ game: folder, rounds: "big,loss,big,loss" });
  const dev = await client(folder);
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
  await page.goto(dev.resolvedUrls!.local[0]!);
  await ready;
  const raise = page.getByRole("button", {
    name: "Raise the bet",
    exact: true,
  });
  await expect(raise).toBeEnabled();
  try {
    await holdTime(page);
    const snapRegion = () => page.screenshot({ clip: smallReelBox });

    // Baseline: big win finishes leaving completely, then loss spin jumps to step 1.
    await startRound(page);
    await page.clock.runFor(1600 + 2700 + 1200);
    await startRound(page);
    await page.clock.runFor(50);
    await page.evaluate(() => {
      const jump = Reflect.get(window, "jumpInRound") as (step: number) => void;
      jump(1);
    });
    await page.clock.runFor(50);
    const cleanJumpAfterBig = await snapRegion();
    await page.keyboard.press("Space");
    await page.clock.runFor(1600);
    await expect(raise).toBeEnabled();

    // Test: big win reaches round-completed, next spin starts 200ms later while still leaving, then jumps to step 1.
    await startRound(page);
    await page.clock.runFor(4200);
    for (let i = 0; i < 30 && !(await raise.isEnabled()); i++) {
      await page.clock.runFor(50);
    }
    await expect(raise).toBeEnabled();
    await page.clock.runFor(200);
    await startRound(page);
    await page.clock.runFor(50);
    await page.evaluate(() => {
      const jump = Reflect.get(window, "jumpInRound") as (step: number) => void;
      jump(1);
    });
    await page.clock.runFor(50);
    const afterJump = await snapRegion();
    const jumpDiff = await compare(
      page,
      afterJump,
      cleanJumpAfterBig,
      zeroRect,
    );
    expect(jumpDiff.different).toBe(0);
  } finally {
    await dev.close();
  }
});

test("corners in landscape and 390px portrait leaves clean windows 500ms beyond leaving", async ({
  page,
}) => {
  const folder = await copyGame(temp, "sample-six");
  await setBoxKind(folder, "corners");
  const bigRound = await findSampleSixRound(
    folder,
    (r) => Number(r.total) / Number(r.wager) >= 8,
  );
  const lossRound = await findSampleSixRound(
    folder,
    (r) => Number(r.total) === 0,
  );
  await writeFile(
    join(folder, "math/rounds/big.json"),
    JSON.stringify(bigRound),
  );
  await writeFile(
    join(folder, "math/rounds/loss.json"),
    JSON.stringify(lossRound),
  );

  await page.setViewportSize({ width: 640, height: 360 });
  await page.clock.install();
  await server.start({ game: folder, rounds: "loss,big,loss" });
  const dev = await client(folder);
  const ready = session(page);
  await page.goto(dev.resolvedUrls!.local[0]!);
  await ready;
  await expect(
    page.getByRole("button", { name: "Spin", exact: true }),
  ).toBeEnabled();
  try {
    await holdTime(page);
    const snapRegion = () => page.screenshot({ clip: smallReelBox });

    await startRound(page);
    await page.clock.runFor(1350);
    const preWinLoss = await snapRegion();

    // Big win in 390x844 portrait, let it leave + 500ms beyond, then turn back to 640x360 landscape and play loss.
    await page.setViewportSize({ width: 390, height: 844 });
    await startRound(page);
    await page.clock.runFor(1350 + 2700 + 1200);
    await page.setViewportSize({ width: 640, height: 360 });
    await startRound(page);
    await page.clock.runFor(1350);
    const afterCorners = await snapRegion();
    const cornersDiff = await compare(page, afterCorners, preWinLoss, zeroRect);
    expect(cornersDiff.different).toBe(0);
  } finally {
    await dev.close();
  }
});
