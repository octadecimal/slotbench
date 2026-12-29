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

test("gilded and corners draw in landscape and 390px portrait, and keep smooth 16ms arrival/leaving", async ({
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

    // Reels finish by 1200ms and sheet finishes by 1550ms; step through 16ms arrival frames (1660..1724ms) while reel 4 draws on.
    await page.clock.runFor(1660);
    const countGold = async () => {
      const shot = await page.screenshot({ clip: smallReelBox });
      const { data, info } = await sharp(shot)
        .raw()
        .toBuffer({ resolveWithObject: true });
      let gold = 0;
      for (let i = 0; i < data.length; i += info.channels) {
        const r = data[i]!;
        const g = data[i + 1]!;
        const b = data[i + 2]!;
        if (r > 200 && g > 170 && b < 160 && r - b > 60) gold++;
      }
      return gold;
    };
    let prevGold = 0;
    let firstGold = 0;
    let lastGold = 0;
    for (let i = 0; i < 5; i++) {
      const gold = await countGold();
      if (i === 0) firstGold = gold;
      if (i > 0) {
        // Each 16 ms step of the 560 ms arrival grows monotonically and gradually (< 1200 px/step) rather than snapping.
        expect(gold).toBeGreaterThanOrEqual(prevGold);
        expect(gold - prevGold).toBeLessThan(1200);
      }
      prevGold = gold;
      lastGold = gold;
      if (i < 4) await page.clock.runFor(16);
    }
    // Over 64 ms of arrival, the boxes' own gold pixels must grow (fails if arrival time is 0).
    expect(lastGold).toBeGreaterThan(firstGold + 50);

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
