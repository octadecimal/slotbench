import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
import { makeGame } from "../make-game/make-game.ts";
import { boxesLook, copyGame, session, shortStops } from "./game-folder.ts";
import { compare } from "./pictures.ts";
import { createServer, freePort } from "./server.ts";
import { drawLess, holdTime, startRound } from "./time.ts";

const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);
const sampleSixPicturesDir = fileURLToPath(
  new URL(
    "../../../../libs/mechanaria/games/sample-six/pictures",
    import.meta.url,
  ),
);

let workerViteCache: string;
let temp: string;
let serverPort: string;
let server: ReturnType<typeof createServer>;
let pageIssues: string[];

test.beforeAll(async ({ browserName }, info) => {
  void browserName;
  workerViteCache = await mkdtemp(
    join(tmpdir(), `mechanaria-boxes-vite-w${info.workerIndex}-`),
  );
});

test.afterAll(async () => {
  if (workerViteCache) {
    await rm(workerViteCache, { recursive: true, force: true });
  }
});

test.beforeEach(async ({ page }) => {
  serverPort = await freePort();
  server = createServer(serverPort);
  temp = await mkdtemp(join(tmpdir(), "mechanaria-boxes-"));
  pageIssues = [];
  page.on("pageerror", (error) => {
    pageIssues.push(`pageerror: ${error.message}`);
  });
  page.on("console", (msg) => {
    const type = msg.type();
    const text = msg.text();
    const isReadPixelsNotice =
      text.includes("GL Driver Message") && text.includes("ReadPixels");
    if (type === "error" || (type === "warning" && !isReadPixelsNotice)) {
      pageIssues.push(`console.${type}: ${text}`);
    }
  });
  page.on("requestfailed", (req) => {
    const err = req.failure()?.errorText ?? "failed";
    if (req.url().startsWith("blob:") && err === "net::ERR_ABORTED") return;
    pageIssues.push(`requestfailed: ${req.method()} ${req.url()} (${err})`);
  });
  page.on("response", (res) => {
    if (res.status() >= 400) {
      pageIssues.push(`http ${res.status()}: ${res.url()}`);
    }
  });
});

test.afterEach(async () => {
  await server.end();
  await rm(temp, { recursive: true });
  expect(
    pageIssues,
    "page must have no failed requests, errors, or warnings",
  ).toEqual([]);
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
      orchestrations?: Record<string, unknown>;
    };
  };
  Object.assign(game.frontend.children.winPresentation.settings, {
    "highlight.style": "boxes",
    "highlight.quiet": "box",
    "highlight.kind": kind,
  });
  if (strength !== undefined) {
    if (strength === 0) {
      throw new Error(
        "Use makeStrengthZeroGame (through makeGame) instead of mutating motion JSON.",
      );
    }
    game.frontend.children.winPresentation.settings["highlight.strength"] =
      strength;
    game.frontend.children.winPresentation.settings["counter.strength"] =
      strength;
  }
  await writeFile(gamePath, JSON.stringify(game, null, 2));
}

async function makeStrengthZeroGame(root: string, kind: "gilded" | "corners") {
  const pics = join(root, "pictures");
  const folder = join(root, "game");
  await cp(sampleSixPicturesDir, pics, { recursive: true });
  const listPath = join(pics, "pictures.json");
  const list = JSON.parse(await readFile(listPath, "utf8")) as {
    wins?: Record<string, unknown>;
  };
  // A list with boxes takes no color to dim with.
  delete list.wins?.["dimColor"];
  list.wins = {
    ...(list.wins ?? {}),
    style: "boxes",
    quiet: "box",
    boxKind: kind,
    strength: 0,
  };
  await writeFile(listPath, JSON.stringify(list, null, 2));
  await makeGame(pics, folder, () => {});
  return folder;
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
  await shortStops(folder);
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

    // The last reel has landed by ~912 ms with shortStops; reel 4 starts arriving at ~912 + 4 * 110 = ~1352 ms.
    await page.clock.runFor(944);
    const baseShot = await page.screenshot({ clip: cell4Row1 });
    const baseParsed = await sharp(baseShot)
      .raw()
      .toBuffer({ resolveWithObject: true });
    const baseRaw = {
      data: baseParsed.data,
      channels: baseParsed.info.channels,
    };

    await page.clock.runFor(16);
    const beforeStart = await boxGoldOverBaseline(
      await page.screenshot({ clip: cell4Row1 }),
      baseRaw,
    );
    expect(beforeStart).toBe(0);

    await page.clock.runFor(448);
    const early = await boxGoldOverBaseline(
      await page.screenshot({ clip: cell4Row1 }),
      baseRaw,
    );
    await page.clock.runFor(640);
    const settled = await boxGoldOverBaseline(
      await page.screenshot({ clip: cell4Row1 }),
      baseRaw,
    );
    expect(settled).toBeGreaterThan(1000);
    // Early frame (~1560 ms) is clearly below the settled box (fails if arrival time is 0).
    expect(early).toBeLessThan(settled * 0.5);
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
  await shortStops(folder);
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

    // Leaving starts at round-completed (~3580 ms with shortStops) and lasts 700 ms down to 0 (~4280 ms).
    await page.clock.runFor(3560);
    const settledShot = await page.screenshot({ clip: cell4Row1 });
    await page.clock.runFor(350);
    const midShot = await page.screenshot({ clip: cell4Row1 });
    await page.clock.runFor(420);
    const afterLeaveParsed = await sharp(
      await page.screenshot({ clip: cell4Row1 }),
    )
      .raw()
      .toBuffer({ resolveWithObject: true });
    const baseRaw = {
      data: afterLeaveParsed.data,
      channels: afterLeaveParsed.info.channels,
    };
    await page.clock.runFor(48);
    const settled = await boxGoldOverBaseline(settledShot, baseRaw);
    const mid = await boxGoldOverBaseline(midShot, baseRaw);
    const afterLeave = await boxGoldOverBaseline(
      await page.screenshot({ clip: cell4Row1 }),
      baseRaw,
    );
    expect(settled).toBeGreaterThan(1000);
    expect(mid).toBeGreaterThan(settled * 0.15);
    expect(mid).toBeLessThan(settled * 0.85);
    expect(afterLeave).toBe(0);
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
  await boxesLook(folder);
  await shortStops(folder);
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
    await drawLess(page);
    await startRound(page);
    await page.clock.runFor(1700);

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
  const folder =
    strength === 0
      ? await makeStrengthZeroGame(sub, kind)
      : await copyGame(sub, "sample-six");
  await shortStops(folder);
  if (strength !== 0) await setBoxKind(folder, kind, strength);
  const bigRound = await findSampleSixRound(
    folder,
    (r) => Number(r.total) / Number(r.wager) >= 8,
  );
  await mkdir(join(folder, "math/rounds"), { recursive: true });
  await writeFile(
    join(folder, "math/rounds/big.json"),
    JSON.stringify(bigRound),
  );

  await page.setViewportSize({ width: 640, height: 360 });
  const dev = await openGame(page, folder, "big");
  try {
    await page.addScriptTag({
      type: "module",
      content:
        'import { game } from "/src/index.ts"; window.__stillGame = game;',
    });
    await page.waitForFunction(
      () => Reflect.get(window, "__stillGame") !== undefined,
    );
    await holdTime(page);
    await drawLess(page);
    await startRound(page);
    await page.clock.runFor(2200);
    // Confirm motion is genuinely loaded and switches to the cheering picture even at strength 0 / reducedMotion.
    const state = await page.evaluate(() =>
      (
        Reflect.get(window, "__stillGame") as {
          motionState?: (
            sceneId: string,
          ) =>
            { readonly pictures: Readonly<Record<string, string>> } | undefined;
        }
      ).motionState?.("pocket-table"),
    );
    expect(
      state?.pictures["piece-gardener"],
      `${kind} (${subName}) must load motion and show cheering picture`,
    ).toBe("piece-gardener-cheer-1");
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

async function countTextureUploads(page: Page) {
  await page.addInitScript(() => {
    const g = globalThis as { __texUploads?: number };
    g.__texUploads = 0;
    for (const proto of [
      WebGL2RenderingContext?.prototype,
      WebGLRenderingContext?.prototype,
    ]) {
      if (!proto) continue;
      for (const fn of ["texImage2D", "texSubImage2D"] as const) {
        const orig = Reflect.get(proto, fn) as (...args: unknown[]) => unknown;
        Reflect.set(proto, fn, function (this: unknown, ...args: unknown[]) {
          g.__texUploads = (g.__texUploads ?? 0) + 1;
          return Reflect.apply(orig, this, args);
        });
      }
    }
  });
}

for (const kind of ["gilded", "corners"] as const) {
  test(`${kind} uploads zero textures once settled across 5 and 15 cells on held clock`, async ({
    page,
  }) => {
    const sub = join(temp, `uploads-${kind}`);
    await mkdir(sub, { recursive: true });
    const folder = await copyGame(sub, "sample-six");
    await shortStops(folder);
    await setBoxKind(folder, kind);
    const gamePath = join(folder, "game.json");
    const gameDoc = JSON.parse(await readFile(gamePath, "utf8")) as {
      frontend: {
        children: { winPresentation: { settings: Record<string, unknown> } };
        orchestrations: Record<string, unknown>;
      };
    };
    gameDoc.frontend.children.winPresentation.settings["counter.countUpTime"] =
      50;
    gameDoc.frontend.children.winPresentation.settings["counter.mediumTime"] =
      50;
    gameDoc.frontend.children.winPresentation.settings["counter.bigTime"] = 50;
    // Keep award-applied held for 5 s so boxes stay active and moving after the 50 ms counter finishes.
    gameDoc.frontend.orchestrations["holdFeature"] = {
      title: "Keep win boxes held during upload count",
      on: { round: "award-applied" },
      do: [{ block: "wait-for-time", ms: 5000 }],
    };
    await writeFile(gamePath, JSON.stringify(gameDoc));

    const bigRound = await findSampleSixRound(
      folder,
      (r) => Number(r.total) / Number(r.wager) >= 8,
    );
    const makeRound = (cellsCount: 5 | 15) => {
      const positions: [number, number][] =
        cellsCount === 5
          ? [0, 1, 2, 3, 4].map((reel): [number, number] => [reel, 1])
          : Array.from({ length: 5 }, (_, reel) =>
              [0, 1, 2].map((row): [number, number] => [reel, row]),
            ).flat();
      const round = structuredClone(bigRound);
      for (const ev of round.events) {
        if (ev.payload.kind === "win-rules-evaluated") {
          ev.payload.candidates = ev.payload.candidates
            .slice(0, 1)
            .map((c) => ({
              ...c,
              disposition: "accepted",
              positions,
            }));
        }
      }
      return round;
    };
    await mkdir(join(folder, "math/rounds"), { recursive: true });
    await writeFile(
      join(folder, "math/rounds/win5.json"),
      JSON.stringify(makeRound(5)),
    );
    await writeFile(
      join(folder, "math/rounds/win15.json"),
      JSON.stringify(makeRound(15)),
    );

    await countTextureUploads(page);
    await page.setViewportSize({ width: 640, height: 360 });
    await page.clock.install();
    const dev = await openGame(page, folder, "win5,win15");
    const raise = page.getByRole("button", {
      name: "Raise the bet",
      exact: true,
    });
    try {
      await holdTime(page);
      const restSnap = await page.screenshot({ clip: smallReelBox });

      for (const cellsCount of [5, 15] as const) {
        await startRound(page);
        // Spin (1100 ms) + stagger (440 ms) + arrival (560 ms) + counter (50 ms) all settled by 2200 ms.
        await page.clock.runFor(2200);
        const startSnap0 = await page.screenshot({ clip: smallReelBox });
        await page.clock.runFor(200);
        const startSnap1 = await page.screenshot({ clip: smallReelBox });
        expect(
          (await compare(page, startSnap0, restSnap, winAmountBox)).different,
          `${kind} ${cellsCount} cells boxes visible at start of upload count`,
        ).toBeGreaterThan(500);
        expect(
          (await compare(page, startSnap1, startSnap0, winAmountBox)).different,
          `${kind} ${cellsCount} cells boxes moving at start of upload count`,
        ).toBeGreaterThan(20);
        await page.evaluate(() => {
          (globalThis as { __texUploads?: number }).__texUploads = 0;
        });
        // Run every 16 ms frame across 2,048 ms (a full 1250 ms running-light lap and 1500+620 ms sheen).
        await page.clock.runFor(2048);
        const uploads = await page.evaluate(
          () => (globalThis as { __texUploads?: number }).__texUploads ?? 0,
        );
        const endSnap0 = await page.screenshot({ clip: smallReelBox });
        await page.clock.runFor(200);
        const endSnap1 = await page.screenshot({ clip: smallReelBox });
        expect(
          (await compare(page, endSnap0, restSnap, winAmountBox)).different,
          `${kind} ${cellsCount} cells boxes visible at end of upload count`,
        ).toBeGreaterThan(500);
        expect(
          (await compare(page, endSnap1, endSnap0, winAmountBox)).different,
          `${kind} ${cellsCount} cells boxes moving at end of upload count`,
        ).toBeGreaterThan(20);
        expect(uploads, `${kind} ${cellsCount} cells settled uploads`).toBe(0);
        if (cellsCount === 5) {
          await page.keyboard.press("Space");
          await page.clock.runFor(100);
          await expect(raise).toBeEnabled();
        }
      }
    } finally {
      await dev.close();
    }
  });
}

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
  await boxesLook(folder);
  await shortStops(folder);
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
    await drawLess(page);
    const snapRegion = () => page.screenshot({ clip: smallReelBox });

    await startRound(page);
    await page.clock.runFor(1300);
    const preWinLoss = await snapRegion();

    await startRound(page);
    await page.clock.runFor(1300 + 800);
    const duringWin = await snapRegion();
    await page.clock.runFor(1900 + 1200);
    // Check BEFORE the next spin so leaving itself is proven (fails if startLeaving() does nothing).
    const afterLeaveBeforeSpin = await snapRegion();
    expect(
      (await compare(page, afterLeaveBeforeSpin, duringWin, winAmountBox))
        .different,
    ).toBeGreaterThan(2000);
    await page.clock.runFor(200);
    expect(
      (
        await compare(
          page,
          await snapRegion(),
          afterLeaveBeforeSpin,
          winAmountBox,
        )
      ).different,
    ).toBe(0);

    await startRound(page);
    await page.clock.runFor(1300);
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
  await boxesLook(folder);
  await shortStops(folder);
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
    await drawLess(page);
    const snapRegion = () => page.screenshot({ clip: smallReelBox });

    await startRound(page);
    await page.clock.runFor(1300);
    const preWinLoss = await snapRegion();

    await startRound(page);
    await page.clock.runFor(1600);
    await page.keyboard.press("Space");
    await page.clock.runFor(100);
    await startRound(page);
    await page.clock.runFor(1300);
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
  await boxesLook(folder);
  await shortStops(folder);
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
    await drawLess(page);
    const snapRegion = () => page.screenshot({ clip: smallReelBox });

    // Baseline: big win finishes leaving completely, then loss spin jumps to step 1.
    await startRound(page);
    await page.clock.runFor(1100 + 2700 + 1200);
    await startRound(page);
    await page.clock.runFor(50);
    await page.evaluate(() => {
      const jump = Reflect.get(window, "jumpInRound") as (step: number) => void;
      jump(1);
    });
    await page.clock.runFor(50);
    const cleanJumpAfterBig = await snapRegion();
    await page.keyboard.press("Space");
    await page.clock.runFor(400);
    await expect(raise).toBeEnabled();

    // Test: big win reaches round-completed, next spin starts 200ms later while still leaving, then jumps to step 1.
    await startRound(page);
    await page.clock.runFor(2400);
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
  await shortStops(folder);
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
    await drawLess(page);
    const snapRegion = () => page.screenshot({ clip: smallReelBox });

    await startRound(page);
    await page.clock.runFor(1200);
    const preWinLoss = await snapRegion();

    // Big win in 390x844 portrait, let it leave + 500ms beyond, then check BEFORE next spin (and after).
    await page.setViewportSize({ width: 390, height: 844 });
    await startRound(page);
    await page.clock.runFor(1200 + 800);
    const duringWin = await snapRegion();
    await page.clock.runFor(1900 + 1200);
    const afterLeaveBeforeSpin = await snapRegion();
    expect(
      (await compare(page, afterLeaveBeforeSpin, duringWin, winAmountBox))
        .different,
    ).toBeGreaterThan(2000);
    await page.clock.runFor(200);
    expect(
      (
        await compare(
          page,
          await snapRegion(),
          afterLeaveBeforeSpin,
          winAmountBox,
        )
      ).different,
    ).toBe(0);
    await page.setViewportSize({ width: 640, height: 360 });

    await startRound(page);
    await page.clock.runFor(1200);
    const afterCorners = await snapRegion();
    const cornersDiff = await compare(page, afterCorners, preWinLoss, zeroRect);
    expect(cornersDiff.different).toBe(0);
  } finally {
    await dev.close();
  }
});

test("jump to the count of round 265 continues light and pulse and leaves cleanly", async ({
  page,
}) => {
  const folder = await copyGame(temp, "sample-six");
  await boxesLook(folder);
  await shortStops(folder);
  const r265 = await findSampleSixRound(
    folder,
    (r) => Number(r.total) / Number(r.wager) >= 8,
  );
  await writeFile(join(folder, "math/rounds/r265.json"), JSON.stringify(r265));
  await page.setViewportSize({ width: 640, height: 360 });
  await page.clock.install();
  await server.start({ game: folder, rounds: "loss,r265" });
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
        "window.jumpToStep = (step) => { engine.jumpTo(step); engine.walkOn(); }; " +
          listener,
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
    await drawLess(page);
    const snapRegion = () => page.screenshot({ clip: smallReelBox });

    await startRound(page);
    await page.clock.runFor(1300);
    await expect(raise).toBeEnabled();

    // Jump to the count step (award-applied), go on, and check +400 and +800 ms.
    const countStep = r265.events.findIndex(
      (e) => e.payload.kind === "award-applied",
    );
    expect(countStep).toBeGreaterThan(4);
    await startRound(page);
    await page.clock.runFor(32);
    await page.evaluate((step) => {
      const jump = Reflect.get(window, "jumpToStep") as (s: number) => void;
      jump(step);
    }, countStep);
    const atJump = await snapRegion();
    await page.clock.runFor(400);
    const at400 = await snapRegion();
    await page.clock.runFor(400);
    const at800 = await snapRegion();

    // Boxes keep moving after the jump (not frozen at jump).
    expect(
      (await compare(page, at400, atJump, winAmountBox)).different,
    ).toBeGreaterThan(20);
    expect(
      (await compare(page, at800, at400, winAmountBox)).different,
    ).toBeGreaterThan(20);

    // Real reload in the middle of the count settles cleanly to the resting screen.
    const reloaded = session(page);
    await page.reload();
    await reloaded;
    await expect(raise).toBeEnabled();
    const afterReload = await snapRegion();
    await page.clock.runFor(200);
    expect(
      (await compare(page, await snapRegion(), afterReload, winAmountBox))
        .different,
    ).toBe(0);
  } finally {
    await dev.close();
  }
});

for (const kind of ["gilded", "corners"] as const) {
  test(`${kind} draws nothing on a loss, quiet plain box at 1x bet including jump and reload, and ${kind} above 1x`, async ({
    page,
  }) => {
    const folder = await copyGame(temp, "sample-six");
    await shortStops(folder);
    await setBoxKind(folder, kind, 1);
    const lossRound = await findSampleSixRound(
      folder,
      (r) => BigInt(r.total) === 0n,
    );
    const evenRound = await findSampleSixRound(
      folder,
      (r) => BigInt(r.total) === BigInt(r.wager),
    );
    const aboveRound = await findSampleSixRound(
      folder,
      (r) =>
        BigInt(r.total) > BigInt(r.wager) &&
        Number(r.total) / Number(r.wager) < 3,
    );
    await mkdir(join(folder, "math/rounds"), { recursive: true });
    await writeFile(
      join(folder, "math/rounds/loss.json"),
      JSON.stringify(lossRound),
    );
    await writeFile(
      join(folder, "math/rounds/even.json"),
      JSON.stringify(evenRound),
    );
    await writeFile(
      join(folder, "math/rounds/above.json"),
      JSON.stringify(aboveRound),
    );

    await page.setViewportSize({ width: 640, height: 360 });
    await page.clock.install();
    await server.start({ game: folder, rounds: "loss,even,above" });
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
          "window.jumpToStep = (step) => { engine.jumpTo(step); engine.walkOn(); }; window.snapInRound = () => input.running.snap(); " +
            listener,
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

      // 1. Forced loss: check every 16 ms frame from spin start until next spin is free.
      await startRound(page);
      for (let t = 0; t < 3500; t += 16) {
        await page.clock.runFor(16);
        if (await raise.isEnabled()) break;
      }
      await expect(raise).toBeEnabled();
      const lossRest = await snapRegion();
      for (let t = 0; t < 600; t += 16) {
        await page.clock.runFor(16);
        expect(
          (await compare(page, await snapRegion(), lossRest, winAmountBox))
            .different,
          `${kind} loss after rest +${t}ms`,
        ).toBe(0);
      }

      // 2. Win of exactly 1x bet: quiet plain box (stands still, no moving light/sheen/pulse).
      await startRound(page);
      await page.clock.runFor(1100);
      const even0 = await snapRegion();
      await page.clock.runFor(300);
      const even400 = await snapRegion();
      expect(
        (await compare(page, even400, even0, winAmountBox)).different,
        `${kind} 1x bet stays quiet during plain box`,
      ).toBe(0);

      // Jump and reload in the 1x bet round still show the quiet plain box.
      const markStep = evenRound.events.findIndex(
        (e) => e.payload.kind === "win-rules-evaluated",
      );
      await page.evaluate((step) => {
        const jump = Reflect.get(window, "jumpToStep") as (s: number) => void;
        jump(step);
      }, markStep);
      await page.clock.runFor(150);
      const evenJump0 = await snapRegion();
      await page.clock.runFor(200);
      expect(
        (await compare(page, await snapRegion(), evenJump0, winAmountBox))
          .different,
        `${kind} 1x bet stays quiet after jump`,
      ).toBe(0);

      await page.evaluate(() => {
        const snap = Reflect.get(window, "snapInRound") as () => void;
        snap();
      });
      const evenSnap0 = await snapRegion();
      await page.clock.runFor(200);
      expect(
        (await compare(page, await snapRegion(), evenSnap0, winAmountBox))
          .different,
        `${kind} 1x bet stays quiet after snap`,
      ).toBe(0);

      const reloaded = session(page);
      await page.reload();
      await reloaded;
      const evenReload0 = await snapRegion();
      await page.clock.runFor(200);
      expect(
        (await compare(page, await snapRegion(), evenReload0, winAmountBox))
          .different,
        `${kind} 1x bet stays quiet after real reload`,
      ).toBe(0);

      await page.clock.runFor(1600);
      await expect(raise).toBeEnabled();
      expect(
        (await compare(page, even0, await snapRegion(), winAmountBox))
          .different,
        `${kind} 1x bet drew a plain box before leaving`,
      ).toBeGreaterThan(500);

      // 3. Win just above 1x bet: game's own box with moving light/sheen/pulse.
      await startRound(page);
      await page.clock.runFor(1400);
      const above0 = await snapRegion();
      await page.clock.runFor(400);
      const above400 = await snapRegion();
      expect(
        (await compare(page, above400, above0, winAmountBox)).different,
        `${kind} above 1x bet animates`,
      ).toBeGreaterThan(20);
    } finally {
      await dev.close();
    }
  });
}

type SpikeAnalysis = {
  readonly count: number;
  readonly box?: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly meanPrev?: readonly [number, number, number];
  readonly meanCur?: readonly [number, number, number];
  readonly meanNext?: readonly [number, number, number];
};

async function analyzeSpikePixels(
  prev: Buffer,
  cur: Buffer,
  next: Buffer,
): Promise<SpikeAnalysis> {
  const [a, b, c] = await Promise.all([
    sharp(prev).raw().toBuffer({ resolveWithObject: true }),
    sharp(cur).raw().toBuffer({ resolveWithObject: true }),
    sharp(next).raw().toBuffer({ resolveWithObject: true }),
  ]);
  const ch = b.info.channels;
  const w = b.info.width;
  let count = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  let pr = 0,
    pg = 0,
    pb = 0;
  let cr = 0,
    cg = 0,
    cbSum = 0;
  let nr = 0,
    ng = 0,
    nb = 0;
  for (let p = 0, i = 0; i < b.data.length; p += 1, i += ch) {
    const ar = a.data[i]!,
      ag = a.data[i + 1]!,
      abCh = a.data[i + 2]!;
    const br = b.data[i]!,
      bg = b.data[i + 1]!,
      bb = b.data[i + 2]!;
    const dr = c.data[i]!,
      dg = c.data[i + 1]!,
      db = c.data[i + 2]!;
    const ab = Math.max(
      Math.abs(ar - br),
      Math.abs(ag - bg),
      Math.abs(abCh - bb),
    );
    const cb = Math.max(
      Math.abs(dr - br),
      Math.abs(dg - bg),
      Math.abs(db - bb),
    );
    const ac = Math.max(
      Math.abs(ar - dr),
      Math.abs(ag - dg),
      Math.abs(abCh - db),
    );
    if (ab > 80 && cb > 80 && ac <= 25) {
      count += 1;
      const x = p % w;
      const y = (p - x) / w;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      pr += ar;
      pg += ag;
      pb += abCh;
      cr += br;
      cg += bg;
      cbSum += bb;
      nr += dr;
      ng += dg;
      nb += db;
    }
  }
  if (count === 0) return { count: 0 };
  const avg = (
    r: number,
    g: number,
    bl: number,
  ): readonly [number, number, number] => [
    Math.round(r / count),
    Math.round(g / count),
    Math.round(bl / count),
  ];
  return {
    count,
    box: {
      x: minX,
      y: minY,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
    },
    meanPrev: avg(pr, pg, pb),
    meanCur: avg(cr, cg, cbSum),
    meanNext: avg(nr, ng, nb),
  };
}

function logSpikeDiagnostic(
  label: string,
  atMs: number,
  analysis: SpikeAnalysis,
  frames: {
    readonly prev: Buffer;
    readonly cur: Buffer;
    readonly next: Buffer;
  },
) {
  console.log(
    `[spike-diagnostic] ${label} at ${atMs}ms: count=${analysis.count} box=${JSON.stringify(analysis.box)} meanRGB prev=${JSON.stringify(analysis.meanPrev)} cur=${JSON.stringify(analysis.meanCur)} next=${JSON.stringify(analysis.meanNext)}`,
  );
  console.log(
    `[spike-diagnostic] ${label} prev-png-base64=${frames.prev.toString("base64")}`,
  );
  console.log(
    `[spike-diagnostic] ${label} cur-png-base64=${frames.cur.toString("base64")}`,
  );
  console.log(
    `[spike-diagnostic] ${label} next-png-base64=${frames.next.toString("base64")}`,
  );
}

for (const kind of ["corners", "gilded"] as const) {
  test(`${kind} two-line portrait win has no single-frame white flash across every 16 ms frame`, async ({
    page,
  }) => {
    const folder = await copyGame(temp, "sample-six");
    await shortStops(folder);
    await setBoxKind(folder, kind, 1);
    const multi2 = await findSampleSixRound(folder, (r) => {
      const ev = r.events.find((e) => e.payload.kind === "win-rules-evaluated");
      if (ev?.payload.kind !== "win-rules-evaluated") return false;
      return (
        ev.payload.candidates.filter((c) => c.disposition === "accepted")
          .length === 2
      );
    });
    await mkdir(join(folder, "math/rounds"), { recursive: true });
    await writeFile(
      join(folder, "math/rounds/multi2.json"),
      JSON.stringify(multi2),
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.install();
    const dev = await openGame(page, folder, "multi2");
    const raise = page.getByRole("button", {
      name: "Raise the bet",
      exact: true,
    });
    try {
      await holdTime(page);
      const portraitReelBox = { x: 25, y: 200, width: 340, height: 220 };
      const snapRegion = () => page.screenshot({ clip: portraitReelBox });

      await startRound(page);
      await page.clock.runFor(860);

      let prev = await snapRegion();
      await page.clock.runFor(16);
      let cur = await snapRegion();
      let worst: {
        atMs: number;
        analysis: SpikeAnalysis;
        frames: { prev: Buffer; cur: Buffer; next: Buffer };
      } = {
        atMs: 0,
        analysis: { count: 0 },
        frames: { prev, cur, next: cur },
      };
      for (let t = 892; t <= 4800; t += 16) {
        await page.clock.runFor(16);
        const next = await snapRegion();
        const analysis = await analyzeSpikePixels(prev, cur, next);
        if (analysis.count > worst.analysis.count) {
          worst = { atMs: t - 16, analysis, frames: { prev, cur, next } };
        }
        prev = cur;
        cur = next;
        if (t > 1600 && (await raise.isEnabled())) break;
      }
      if (worst.analysis.count >= 300) {
        logSpikeDiagnostic(
          `${kind} two-line portrait`,
          worst.atMs,
          worst.analysis,
          worst.frames,
        );
      }
      expect(
        worst.analysis.count,
        `${kind} max 1-frame spike pixels at ${worst.atMs}ms (box=${JSON.stringify(worst.analysis.box)}, meanRGB=${JSON.stringify({ prev: worst.analysis.meanPrev, cur: worst.analysis.meanCur, next: worst.analysis.meanNext })})`,
      ).toBeLessThan(300);
    } finally {
      await dev.close();
    }
  });
}

test("corners 15-cell win and reducedMotion have no single-frame white flash across 16 ms frames", async ({
  page,
}) => {
  const folder = await copyGame(temp, "sample-six");
  await shortStops(folder);
  await setBoxKind(folder, "corners", 1);
  const bigRound = await findSampleSixRound(
    folder,
    (r) => Number(r.total) / Number(r.wager) >= 8,
  );
  const all15Positions: [number, number][] = Array.from(
    { length: 5 },
    (_, reel) => [0, 1, 2].map((row): [number, number] => [reel, row]),
  ).flat();
  const round15 = structuredClone(bigRound);
  for (const ev of round15.events) {
    if (ev.payload.kind === "win-rules-evaluated") {
      ev.payload.candidates = ev.payload.candidates.slice(0, 1).map((c) => ({
        ...c,
        disposition: "accepted",
        positions: all15Positions,
      }));
    }
  }
  await mkdir(join(folder, "math/rounds"), { recursive: true });
  await writeFile(
    join(folder, "math/rounds/big.json"),
    JSON.stringify(round15),
  );

  await page.setViewportSize({ width: 640, height: 360 });
  await page.clock.install();
  const dev = await openGame(page, folder, "big");
  const raise = page.getByRole("button", {
    name: "Raise the bet",
    exact: true,
  });
  const checkRound = async (label: string) => {
    await startRound(page);
    await page.clock.runFor(860);
    let prev = await page.screenshot({ clip: smallReelBox });
    await page.clock.runFor(16);
    let cur = await page.screenshot({ clip: smallReelBox });
    let worst: {
      atMs: number;
      analysis: SpikeAnalysis;
      frames: { prev: Buffer; cur: Buffer; next: Buffer };
    } = {
      atMs: 0,
      analysis: { count: 0 },
      frames: { prev, cur, next: cur },
    };
    for (let t = 892; t <= 4600; t += 16) {
      await page.clock.runFor(16);
      const next = await page.screenshot({ clip: smallReelBox });
      const analysis = await analyzeSpikePixels(prev, cur, next);
      if (analysis.count > worst.analysis.count) {
        worst = { atMs: t - 16, analysis, frames: { prev, cur, next } };
      }
      prev = cur;
      cur = next;
      if (t > 1600 && (await raise.isEnabled())) break;
    }
    if (worst.analysis.count >= 300) {
      logSpikeDiagnostic(label, worst.atMs, worst.analysis, worst.frames);
    }
    expect(
      worst.analysis.count,
      `${label} max 1-frame spike pixels at ${worst.atMs}ms (box=${JSON.stringify(worst.analysis.box)}, meanRGB=${JSON.stringify({ prev: worst.analysis.meanPrev, cur: worst.analysis.meanCur, next: worst.analysis.meanNext })})`,
    ).toBeLessThan(300);
  };
  try {
    await holdTime(page);
    await checkRound("corners 15 cells");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await checkRound("corners 15 cells reducedMotion");
  } finally {
    await dev.close();
  }
});

// Ten moments in all, from the start of the spin through landing, box arrival, count-up,
// and leaving. The later the moment, the more is drawn before it, and CI draws without a
// graphics card. So each late one is a test of its own.
const skipDelays: readonly (readonly number[])[] = [
  [320, 100, 600, 1500],
  [2440, 2720],
  [3070],
  [3670],
  [4370],
  [4920],
];

for (const [kind, delays] of (["corners", "gilded"] as const).flatMap((kind) =>
  skipDelays.map((delays) => [kind, delays] as const),
)) {
  test(`${kind} skips cleanly at ${delays.join(", ")} ms before a losing spin`, async ({
    page,
  }) => {
    const folder = await copyGame(temp, "sample-six");
    await setBoxKind(folder, kind, 1);
    const bytes = await readFile(join(folder, "math/sample-six.tar"));
    const verified = verifyArchive(bytes);
    if (!verified.ok) throw new Error("Bad archive");
    const rounds = verified.archive.rounds.map((raw) =>
      mustPass("round", checkRecordedRound(raw)),
    );
    const r265 = rounds[265];
    const loss = rounds.find((r) => BigInt(r.total) === 0n);
    if (!r265 || !loss) throw new Error("Missing round 265 or loss round");
    await mkdir(join(folder, "math/rounds"), { recursive: true });
    await writeFile(
      join(folder, "math/rounds/r265.json"),
      JSON.stringify(r265),
    );
    await writeFile(
      join(folder, "math/rounds/loss.json"),
      JSON.stringify(loss),
    );

    const checkMidSpin = delays.includes(320);
    const roundList = ["loss", ...delays.map(() => "r265,loss")].join(",");

    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
    });

    await page.setViewportSize({ width: 640, height: 360 });
    await page.clock.install();
    const dev = await openGame(page, folder, roundList);
    await page.addScriptTag({
      type: "module",
      content:
        'import { game } from "/src/index.ts"; window.__skipGame = game;',
    });
    await page.waitForFunction(
      () => Reflect.get(window, "__skipGame") !== undefined,
    );
    const alignBreathing = async () => {
      await page.evaluate(() => {
        (
          Reflect.get(window, "__skipGame") as {
            stage: { snap: () => void };
          }
        ).stage.snap();
      });
      await page.clock.runFor(16);
    };
    const readMotion = () =>
      page.evaluate(() =>
        (
          Reflect.get(window, "__skipGame") as {
            motionState: (sceneId: string) =>
              | {
                  pictures: Record<string, string>;
                  rigTopY: Record<string, number>;
                  particles: number;
                  clips: readonly { clip: string; elapsed: number }[];
                }
              | undefined;
          }
        ).motionState("pocket-table"),
      );
    const raise = page.getByRole("button", {
      name: "Raise the bet",
      exact: true,
    });
    // Full board + gardener (at x = 477..556 on 640x360) with zero excluded region.
    const checkClip = { x: 16, y: 50, width: 550, height: 195 };
    // Multiples of 16 ms so both losing spins land on identical animation and breathing frames.
    const spinSampleTimes = [
      192, 384, 576, 768, 960, 1152, 1312, 1440, 1920, 2400, 2880,
    ];
    const captureLossSpin = async () => {
      const frames: Buffer[] = [];
      await alignBreathing();
      await startRound(page);
      let elapsed = 0;
      for (const t of spinSampleTimes) {
        await page.clock.runFor(t - elapsed);
        elapsed = t;
        frames.push(await page.screenshot({ clip: checkClip }));
      }
      return frames;
    };
    try {
      await holdTime(page);
      // Baseline: a clean losing spin (with per-192ms frames when checking 320 ms mid-spin).
      let cleanLossFrames: Buffer[] | undefined;
      let cleanLoss: Buffer;
      if (checkMidSpin) {
        cleanLossFrames = await captureLossSpin();
        await expect(raise).toBeEnabled();
        await alignBreathing();
        cleanLoss = await page.screenshot({ clip: checkClip });
      } else {
        await startRound(page);
        await page.clock.runFor(2860);
        await expect(raise).toBeEnabled();
        await alignBreathing();
        cleanLoss = await page.screenshot({ clip: checkClip });
      }

      for (const delay of delays) {
        // Start winning round 265, advance `delay` ms from spin start, then skip while active.
        await startRound(page);
        await page.clock.runFor(delay);
        await expect(
          raise,
          `${kind} must still be in active round at ${delay}ms before skip`,
        ).toBeDisabled();
        await page.keyboard.press("Space");
        await page.clock.runFor(160);
        await expect(
          raise,
          `${kind} controls free immediately after skip at ${delay}ms`,
        ).toBeEnabled();
        expect(errors, `${kind} errors after skip at ${delay}ms`).toEqual([]);
        const afterSkipState = await readMotion();
        expect(
          afterSkipState?.pictures["piece-gardener"],
          `${kind} resting figure picture shown immediately after skip at ${delay}ms`,
        ).toBe("piece-gardener-1");
        expect(
          afterSkipState?.particles,
          `${kind} zero live particles after skip at ${delay}ms`,
        ).toBe(0);
        expect(
          afterSkipState?.clips ?? [],
          `${kind} no active win/particle clips after skip at ${delay}ms`,
        ).toEqual([]);

        if (delay === 320 && cleanLossFrames) {
          // Compare every 192 ms across the losing spin against the clean losing spin (including gardener!).
          const frames = await captureLossSpin();
          await expect(
            raise,
            `${kind} losing spin ended after skip at ${delay}ms`,
          ).toBeEnabled();
          expect(
            errors,
            `${kind} errors during losing spin after skip at ${delay}ms`,
          ).toEqual([]);
          const postLossState = await readMotion();
          expect(postLossState?.pictures["piece-gardener"]).toBe(
            "piece-gardener-1",
          );
          expect(postLossState?.particles).toBe(0);
          for (let i = 0; i < spinSampleTimes.length; i++) {
            const t = spinSampleTimes[i]!;
            if (t <= 576) {
              // At 192 ms, r265's starting symbols are still leaving the reels; check both the
              // background + gardener outside the reels (no dark sheet, exact breathing match)
              // AND the static frame/dividers & highlight range across the reel area.
              const frameRaw = await sharp(frames[i])
                .raw()
                .toBuffer({ resolveWithObject: true });
              const cleanRaw = await sharp(cleanLossFrames[i])
                .raw()
                .toBuffer({ resolveWithObject: true });
              const cleanNextA = await sharp(cleanLossFrames[1])
                .raw()
                .toBuffer({ resolveWithObject: true });
              const cleanNextB = await sharp(cleanLossFrames[2])
                .raw()
                .toBuffer({ resolveWithObject: true });
              let bgDiff = 0;
              let reelFrameDiff = 0;
              let reelBrightHighlight = 0;
              for (let y = 0; y < frameRaw.info.height; y++) {
                for (let x = 0; x < frameRaw.info.width; x++) {
                  const o =
                    (y * frameRaw.info.width + x) * frameRaw.info.channels;
                  const r = frameRaw.data[o]!;
                  const g = frameRaw.data[o + 1]!;
                  const b = frameRaw.data[o + 2]!;
                  const cr = cleanRaw.data[o]!;
                  const cg = cleanRaw.data[o + 1]!;
                  const cb = cleanRaw.data[o + 2]!;
                  const differs =
                    Math.abs(r - cr) > 2 ||
                    Math.abs(g - cg) > 2 ||
                    Math.abs(b - cb) > 2;
                  // Outside reel opening (left border x < 90 or right side incl. gardener x >= 456) must match pixel-for-pixel.
                  if (x < 90 || x >= 456) {
                    if (differs) bgDiff++;
                    continue;
                  }
                  const isStaticFrame =
                    cr < 90 &&
                    cr === cleanNextA.data[o] &&
                    cg === cleanNextA.data[o + 1] &&
                    cb === cleanNextA.data[o + 2] &&
                    cr === cleanNextB.data[o] &&
                    cg === cleanNextB.data[o + 1] &&
                    cb === cleanNextB.data[o + 2];
                  if (isStaticFrame && differs) reelFrameDiff++;
                  if (
                    differs &&
                    ((r > 245 && g > 240 && b > 225) ||
                      (r > 220 && g > 165 && b < 90))
                  ) {
                    reelBrightHighlight++;
                  }
                }
              }
              expect(
                bgDiff,
                `${kind} no dark sheet or figure/particle diff at 192ms into losing spin after 320ms skip`,
              ).toBe(0);
              expect(
                reelFrameDiff,
                `${kind} no box or light on reel frame/dividers at 192ms into losing spin after 320ms skip`,
              ).toBe(0);
              expect(
                reelBrightHighlight,
                `${kind} no bright running light or sheen in reel area at 192ms into losing spin after 320ms skip`,
              ).toBe(0);
              continue;
            }
            const diff = await compare(
              page,
              frames[i]!,
              cleanLossFrames[i]!,
              zeroRect,
            );
            expect(
              diff.different,
              `${kind} losing spin after 320ms skip matches clean loss pixel-for-pixel (incl. gardener) at ${t}ms`,
            ).toBe(0);
          }
          continue;
        }

        // Immediately start the losing spin without snapping away leaving effects, verify
        // particles fade within 320 ms and way-back finishes, then compare pixel-for-pixel at aligned breathing.
        await startRound(page);
        await page.clock.runFor(320);
        const earlyLossState = await readMotion();
        expect(
          earlyLossState?.particles,
          `${kind} particles gone within 320 ms of losing spin after ${delay}ms`,
        ).toBe(0);
        expect(
          earlyLossState?.pictures["piece-gardener"],
          `${kind} resting picture shown by 320 ms of losing spin after ${delay}ms`,
        ).toBe("piece-gardener-1");
        await page.clock.runFor(2860 - 320);
        await expect(
          raise,
          `${kind} losing spin ended after skip at ${delay}ms`,
        ).toBeEnabled();
        expect(
          errors,
          `${kind} errors during losing spin after skip at ${delay}ms`,
        ).toEqual([]);
        const settledState = await readMotion();
        expect(settledState?.pictures["piece-gardener"]).toBe(
          "piece-gardener-1",
        );
        expect(settledState?.particles).toBe(0);
        expect(settledState?.clips ?? []).toEqual([]);

        await alignBreathing();
        const shot = await page.screenshot({ clip: checkClip });
        const diff = await compare(page, shot, cleanLoss, zeroRect);
        expect(
          diff.different,
          `${kind} losing spin matches clean loss pixel-for-pixel (incl. gardener) after skip at ${delay}ms`,
        ).toBe(0);
        // Check 120 ms later that figure stays on resting picture with 0 live particles.
        await page.clock.runFor(120);
        const laterState = await readMotion();
        expect(laterState?.pictures["piece-gardener"]).toBe("piece-gardener-1");
        expect(laterState?.particles).toBe(0);
      }
    } finally {
      await dev.close();
    }
  });
}

async function setWinStyle(
  folder: string,
  style: "boxes" | "symbols",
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
  // A quiet return shows its box, and symbol wins have the sheet and no dimming.
  Object.assign(game.frontend.children.winPresentation.settings, {
    "highlight.style": style,
    "highlight.quiet": "box",
    ...(style === "symbols" && { "highlight.dim": 0 }),
  });
  if (strength !== undefined) {
    game.frontend.children.winPresentation.settings["highlight.strength"] =
      strength;
  }
  await writeFile(gamePath, JSON.stringify(game, null, 2));
}

async function makeAll15Round(folder: string) {
  const big = await findSampleSixRound(
    folder,
    (r) => Number(r.total) / Number(r.wager) >= 8,
  );
  const all15: [number, number][] = [];
  for (let reel = 0; reel < 5; reel++) {
    for (let row = 0; row < 3; row++) all15.push([reel, row]);
  }
  const patched: RecordedRound = {
    ...big,
    events: big.events.map((ev) =>
      ev.payload.kind === "win-rules-evaluated"
        ? {
            ...ev,
            payload: {
              ...ev.payload,
              candidates: [
                {
                  ...ev.payload.candidates[0]!,
                  disposition: "accepted",
                  positions: all15,
                },
              ],
            },
          }
        : ev,
    ),
  };
  await writeFile(
    join(folder, "math/rounds/all15.json"),
    JSON.stringify(patched),
  );
}

for (const kind of ["gilded", "corners"] as const) {
  for (const [layout, viewport] of [
    ["landscape", { width: 640, height: 360 }],
    ["portrait", { width: 360, height: 640 }],
  ] as const) {
    test(`${kind} 15-cell win draws a box in every cell with clear gaps in ${layout}`, async ({
      page,
    }) => {
      const sub = join(temp, `gap-${kind}-${layout}`);
      await mkdir(sub, { recursive: true });
      const folder = await copyGame(sub, "sample-six");
      await shortStops(folder);
      await setBoxKind(folder, kind, 1);
      await makeAll15Round(folder);

      await page.setViewportSize(viewport);
      await page.clock.install();
      const dev = await openGame(page, folder, "all15");
      try {
        await page.addScriptTag({
          type: "module",
          content:
            'import { game } from "/src/index.ts"; window.__boxGapGame = game;',
        });
        await page.waitForFunction(
          () => Reflect.get(window, "__boxGapGame") !== undefined,
        );
        await holdTime(page);
        await drawLess(page);

        interface BoxGapGame {
          corners: (ref: {
            scene: string;
            element: string;
          }) => readonly { x: number; y: number }[] | undefined;
          stage: {
            call: (
              trigger: string,
              data: Record<string, unknown>,
            ) => Promise<unknown>;
          };
        }

        const expectedMinW = layout === "portrait" ? 290 : 255;
        const expectedMaxW = layout === "portrait" ? 315 : 280;
        await expect
          .poll(async () =>
            page.evaluate(() => {
              const g = Reflect.get(window, "__boxGapGame") as BoxGapGame;
              const c = g.corners({
                scene: "pocket-table",
                element: "reel-cells",
              });
              if (!c) return 0;
              const xs = c.map((p) => p.x);
              return Math.max(...xs) - Math.min(...xs);
            }),
          )
          .toBeGreaterThanOrEqual(expectedMinW);
        await expect
          .poll(async () =>
            page.evaluate(() => {
              const g = Reflect.get(window, "__boxGapGame") as BoxGapGame;
              const c = g.corners({
                scene: "pocket-table",
                element: "reel-cells",
              });
              if (!c) return 9999;
              const xs = c.map((p) => p.x);
              return Math.max(...xs) - Math.min(...xs);
            }),
          )
          .toBeLessThanOrEqual(expectedMaxW);
        await page.clock.runFor(64);

        const opening = await page.evaluate(() => {
          const g = Reflect.get(window, "__boxGapGame") as BoxGapGame;
          const c = g.corners({ scene: "pocket-table", element: "reel-cells" });
          if (!c) throw new Error("Missing reel-cells corners");
          const xs = c.map((p) => p.x);
          const ys = c.map((p) => p.y);
          const minX = Math.min(...xs);
          const maxX = Math.max(...xs);
          const minY = Math.min(...ys);
          const maxY = Math.max(...ys);
          const x = Math.floor(minX);
          const y = Math.floor(minY);
          return {
            x,
            y,
            width: Math.ceil(maxX) - x,
            height: Math.ceil(maxY) - y,
            minX,
            maxX,
            minY,
            maxY,
          };
        });
        const clip = {
          x: opening.x,
          y: opening.y,
          width: opening.width,
          height: opening.height,
        };

        const samples: {
          readonly label: string;
          readonly allReelsExpected: boolean;
          readonly withBoxes: Buffer;
          readonly withoutBoxes: Buffer;
        }[] = [];
        const capturePair = async (
          label: string,
          allReelsExpected: boolean,
        ) => {
          await page.evaluate(async () => {
            const g = Reflect.get(window, "__boxGapGame") as BoxGapGame;
            await g.stage.call("show", {
              element: { scene: "pocket-table", element: "win-outlines" },
            });
          });
          const withBoxes = await page.screenshot({ clip });
          await page.evaluate(async () => {
            const g = Reflect.get(window, "__boxGapGame") as BoxGapGame;
            await g.stage.call("hide", {
              element: { scene: "pocket-table", element: "win-outlines" },
            });
          });
          const withoutBoxes = await page.screenshot({ clip });
          await page.evaluate(async () => {
            const g = Reflect.get(window, "__boxGapGame") as BoxGapGame;
            await g.stage.call("show", {
              element: { scene: "pocket-table", element: "win-outlines" },
            });
          });
          samples.push({ label, allReelsExpected, withBoxes, withoutBoxes });
        };

        await startRound(page);
        await page.clock.runFor(1100);
        // Sample across early arrival, full-board arrival (reel 5 mid-arrival), settled pulse/light, and leaving.
        for (const [delta, label, allReelsExpected] of [
          [160, "arrival-early", false],
          [400, "arrival-all", true],
          [360, "settled-1", true],
          [480, "settled-2", true],
          [1160, "leaving", true],
        ] as const) {
          await page.clock.runFor(delta);
          await capturePair(`${kind} ${layout} ${label}`, allReelsExpected);
        }

        for (const {
          label,
          allReelsExpected,
          withBoxes,
          withoutBoxes,
        } of samples) {
          const curRaw = await sharp(withBoxes)
            .ensureAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true });
          const cleanRaw = await sharp(withoutBoxes)
            .ensureAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true });
          const { width: w, height: h } = cleanRaw.info;
          const colBounds = [0, 1, 2, 3, 4, 5].map(
            (c) =>
              Math.floor(
                opening.minX + (c * (opening.maxX - opening.minX)) / 5,
              ) - opening.x,
          );
          const rowBounds = [0, 1, 2, 3].map(
            (r) =>
              Math.floor(
                opening.minY + (r * (opening.maxY - opening.minY)) / 3,
              ) - opening.y,
          );
          const vSeams = colBounds.slice(1, 5);
          const hSeams = rowBounds.slice(1, 3);

          // Verify every expected cell individually draws visible box pixels.
          const colsToCheck = allReelsExpected ? [0, 1, 2, 3, 4] : [0];
          for (const col of colsToCheck) {
            const x0 = Math.max(0, colBounds[col]! + 1);
            const x1 = Math.min(w, colBounds[col + 1]!);
            for (let row = 0; row < 3; row++) {
              const y0 = Math.max(0, rowBounds[row]! + 1);
              const y1 = Math.min(h, rowBounds[row + 1]!);
              let cellChanged = 0;
              for (let y = y0; y < y1; y++) {
                for (let x = x0; x < x1; x++) {
                  const o = (y * w + x) * 4;
                  const d =
                    Math.abs(curRaw.data[o]! - cleanRaw.data[o]!) +
                    Math.abs(curRaw.data[o + 1]! - cleanRaw.data[o + 1]!) +
                    Math.abs(curRaw.data[o + 2]! - cleanRaw.data[o + 2]!);
                  if (d > 40) cellChanged++;
                }
              }
              expect(
                cellChanged,
                `${label}: reel ${col + 1} row ${row + 1} must draw a visible box`,
              ).toBeGreaterThanOrEqual(25);
            }
          }

          // Every pixel directly on the horizontal seam between adjacent rows must be untouched
          // by win-outlines (no box stroke, drop shadow, or running light spilling across rows).
          let hSpill = 0;
          const hFirst: string[] = [];
          for (const sy of hSeams) {
            for (let x = 2; x < w - 2; x++) {
              const o = (sy * w + x) * 4;
              const d = Math.max(
                Math.abs(curRaw.data[o]! - cleanRaw.data[o]!),
                Math.abs(curRaw.data[o + 1]! - cleanRaw.data[o + 1]!),
                Math.abs(curRaw.data[o + 2]! - cleanRaw.data[o + 2]!),
              );
              if (d > 4) {
                hSpill++;
                if (hFirst.length < 5) {
                  hFirst.push(
                    `(${x},${sy}):[${curRaw.data[o]},${curRaw.data[o + 1]},${curRaw.data[o + 2]}]vs[${cleanRaw.data[o]},${cleanRaw.data[o + 1]},${cleanRaw.data[o + 2]}]`,
                  );
                }
              }
            }
          }
          expect(
            hSpill,
            `${label}: horizontal seam between stacked boxes must stay clear (w=${w} h=${h} seams=${hSeams.join(",")} sample=${hFirst.join(" ")})`,
          ).toBe(0);

          // Every pixel directly on the vertical seam between adjacent reels must also be untouched.
          let vSpill = 0;
          const vFirst: string[] = [];
          for (const sx of vSeams) {
            for (let y = 2; y < h - 2; y++) {
              const o = (y * w + sx) * 4;
              const d = Math.max(
                Math.abs(curRaw.data[o]! - cleanRaw.data[o]!),
                Math.abs(curRaw.data[o + 1]! - cleanRaw.data[o + 1]!),
                Math.abs(curRaw.data[o + 2]! - cleanRaw.data[o + 2]!),
              );
              if (d > 4) {
                vSpill++;
                if (vFirst.length < 5) {
                  vFirst.push(
                    `(${sx},${y}):[${curRaw.data[o]},${curRaw.data[o + 1]},${curRaw.data[o + 2]}]vs[${cleanRaw.data[o]},${cleanRaw.data[o + 1]},${cleanRaw.data[o + 2]}]`,
                  );
                }
              }
            }
          }
          expect(
            vSpill,
            `${label}: vertical seam between side-by-side boxes must stay clear (w=${w} h=${h} seams=${vSeams.join(",")} sample=${vFirst.join(" ")})`,
          ).toBe(0);
        }
      } finally {
        await dev.close();
      }
    });
  }
}

for (const style of ["boxes", "symbols"] as const) {
  test(`early spin at 100 ms and 350 ms after a finished big win fades ${style} within 300 ms without delaying reels`, async ({
    page,
  }) => {
    const sub = join(temp, `early-${style}`);
    await mkdir(sub, { recursive: true });
    const folder = await copyGame(sub, "sample-six");
    await setWinStyle(folder, style, 1);
    if (style === "symbols") {
      // Align all 5 reels' start (startStagger: 0), so every one of the 5 promoted winners
      // lifts and travels downward within the 300 ms early-spin leaving fade.
      const gamePath = join(folder, "game.json");
      const doc = JSON.parse(await readFile(gamePath, "utf8")) as {
        frontend: {
          children: { reelSet: { settings: Record<string, unknown> } };
        };
      };
      Object.assign(doc.frontend.children.reelSet.settings, {
        startStagger: 0,
        minSpinMs: 0,
        stagger: 80,
        springMs: 0,
        // Reels that stop this close together cannot be held back.
        tensionCount: 0,
        // The count below is there to catch a winner drawn twice: no faint copies in it.
        trail: 0,
      });
      await writeFile(gamePath, JSON.stringify(doc, null, 2));
    }

    if (style === "symbols") {
      // Count WebGL quads rendered per frame so duplicate strip symbols behind promoted winners fail.
      await page.addInitScript(() => {
        let frameQuads = 0;
        const wrap = (
          proto: Pick<WebGLRenderingContext, "drawElements"> | undefined,
        ) => {
          if (!proto?.drawElements) return;
          const orig = proto.drawElements;
          proto.drawElements = function (
            this: WebGLRenderingContext,
            mode: number,
            count: number,
            type: number,
            offset: number,
          ) {
            if (mode === 4) frameQuads += count / 6;
            orig.call(this, mode, count, type, offset);
          };
        };
        if (typeof WebGL2RenderingContext !== "undefined") {
          wrap(WebGL2RenderingContext.prototype);
        }
        if (typeof WebGLRenderingContext !== "undefined") {
          wrap(WebGLRenderingContext.prototype);
        }
        Reflect.set(window, "__resetQuadCount", () => {
          frameQuads = 0;
        });
        Reflect.set(window, "__readQuadCount", () => frameQuads);
      });
    }

    await page.setViewportSize({ width: 480, height: 270 });
    await page.clock.install();
    const dev = await openGame(page, folder, "big-win,loss,big-win,loss");
    const raise = page.getByRole("button", {
      name: "Raise the bet",
      exact: true,
    });
    // Win readout ink area (bottom right beside spin button at 480x270) and reel region.
    const winReadoutClip = { x: 292, y: 230, width: 52, height: 34 };
    const reelClip = { x: 138, y: 55, width: 204, height: 120 };
    try {
      let openingBox:
        | {
            readonly x: number;
            readonly y: number;
            readonly width: number;
            readonly height: number;
            readonly minX: number;
            readonly maxX: number;
            readonly minY: number;
            readonly maxY: number;
          }
        | undefined;
      if (style === "symbols") {
        await page.addScriptTag({
          type: "module",
          content:
            'import { game } from "/src/index.ts"; window.__earlySpinGame = game;',
        });
        await page.waitForFunction(
          () => Reflect.get(window, "__earlySpinGame") !== undefined,
        );
      }
      await holdTime(page);
      if (style === "symbols") {
        openingBox = await page.evaluate(() => {
          const g = Reflect.get(window, "__earlySpinGame") as {
            corners: (ref: {
              scene: string;
              element: string;
            }) => readonly { x: number; y: number }[] | undefined;
          };
          const c = g.corners({ scene: "pocket-table", element: "reel-cells" });
          if (!c) throw new Error("Missing reel-cells corners");
          const xs = c.map((p) => p.x);
          const ys = c.map((p) => p.y);
          const minX = Math.min(...xs);
          const maxX = Math.max(...xs);
          const minY = Math.min(...ys);
          const maxY = Math.max(...ys);
          const x = Math.floor(minX);
          const y = Math.floor(minY);
          return {
            x,
            y,
            width: Math.ceil(maxX) - x,
            height: Math.ceil(maxY) - y,
            minX,
            maxX,
            minY,
            maxY,
          };
        });
      }

      const meanLuma = async (clip: {
        x: number;
        y: number;
        width: number;
        height: number;
      }) => {
        const { data, info } = await sharp(await page.screenshot({ clip }))
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        let sum = 0;
        for (let i = 0; i < data.length; i += 4) {
          sum += data[i]! * 0.299 + data[i + 1]! * 0.587 + data[i + 2]! * 0.114;
        }
        return sum / (info.width * info.height);
      };

      const bestVerticalShift = (
        beforeData: Buffer,
        afterData: Buffer,
        w: number,
        h: number,
        colBounds: readonly number[],
        rowBounds: readonly number[],
        col: number,
        row: number,
      ) => {
        const x0 = Math.max(0, colBounds[col]! + 4);
        const x1 = Math.min(w, colBounds[col + 1]! - 4);
        const y0 = Math.max(0, rowBounds[row]! + 4);
        const y1 = Math.min(h, rowBounds[row + 1]! - 4);
        const cellH = rowBounds[row + 1]! - rowBounds[row]!;
        const maxDy = Math.min(Math.round(cellH), h - y1);
        let bestDy = 0;
        let bestMad = Infinity;
        let madAt0 = Infinity;
        for (let dy = 0; dy <= maxDy; dy++) {
          let sum = 0;
          let n = 0;
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              const o0 = (y * w + x) * 4;
              const o1 = ((y + dy) * w + x) * 4;
              sum +=
                Math.abs(beforeData[o0]! - afterData[o1]!) +
                Math.abs(beforeData[o0 + 1]! - afterData[o1 + 1]!) +
                Math.abs(beforeData[o0 + 2]! - afterData[o1 + 2]!);
              n++;
            }
          }
          const mad = n > 0 ? sum / n : Infinity;
          if (dy === 0) madAt0 = mad;
          if (mad < bestMad) {
            bestMad = mad;
            bestDy = dy;
          }
        }
        return { bestDy, bestMad, madAt0, cellH };
      };

      // Measure baseline empty win readout luma before any win.
      const emptyReadoutLuma = await meanLuma(winReadoutClip);

      for (const waitMs of [96, 352] as const) {
        await startRound(page);
        for (let i = 0; i < 60; i++) {
          if (await raise.isEnabled()) break;
          await page.clock.runFor(100);
        }
        await expect(raise).toBeEnabled();

        // Advance `waitMs` into the finished win's 700 ms leaving phase.
        await page.clock.runFor(waitMs - 16);
        if (style === "symbols") {
          await page.evaluate(() =>
            (Reflect.get(window, "__resetQuadCount") as () => void)(),
          );
        }
        await page.clock.runFor(16);
        const restQuads =
          style === "symbols"
            ? await page.evaluate(() =>
                (Reflect.get(window, "__readQuadCount") as () => number)(),
              )
            : 0;
        const beforeReadout = await meanLuma(winReadoutClip);
        const beforeReel = await page.screenshot({ clip: reelClip });
        const beforeOpeningRaw =
          style === "symbols" && openingBox
            ? await sharp(
                await page.screenshot({
                  clip: {
                    x: openingBox.x,
                    y: openingBox.y,
                    width: openingBox.width,
                    height: openingBox.height,
                  },
                }),
              )
                .ensureAlpha()
                .raw()
                .toBuffer({ resolveWithObject: true })
            : undefined;
        expect(
          beforeReadout - emptyReadoutLuma,
          `${style} wait=${waitMs}ms: win amount must still be visible before early spin`,
        ).toBeGreaterThan(8);

        // Start a new losing spin while the finished win is still leaving.
        await startRound(page);
        const readoutSteps: number[] = [await meanLuma(winReadoutClip)];
        let reelMovedAt64 = false;
        let at112OpeningRaw:
          | {
              readonly data: Buffer;
              readonly info: {
                readonly width: number;
                readonly height: number;
              };
            }
          | undefined;
        for (let t = 16; t <= 336; t += 16) {
          if (style === "symbols" && (t === 16 || t === 80 || t === 128)) {
            await page.evaluate(() =>
              (Reflect.get(window, "__resetQuadCount") as () => void)(),
            );
          }
          await page.clock.runFor(16);
          if (style === "symbols" && (t === 16 || t === 80 || t === 128)) {
            const rollingQuads = await page.evaluate(() =>
              (Reflect.get(window, "__readQuadCount") as () => number)(),
            );
            expect(
              rollingQuads,
              `${style} wait=${waitMs}ms t=${t}ms: rolling frame drew ${rollingQuads} quads vs ${restQuads} at rest (duplicate winning symbol drawn behind promoted winner)`,
            ).toBeLessThanOrEqual(restQuads);
          }
          readoutSteps.push(await meanLuma(winReadoutClip));
          if (t === 64) {
            const at64 = await page.screenshot({ clip: reelClip });
            const d = await compare(page, beforeReel, at64, zeroRect);
            reelMovedAt64 = d.different > 200;
          }
          if (t === 112 && style === "symbols" && openingBox) {
            at112OpeningRaw = await sharp(
              await page.screenshot({
                clip: {
                  x: openingBox.x,
                  y: openingBox.y,
                  width: openingBox.width,
                  height: openingBox.height,
                },
              }),
            )
              .ensureAlpha()
              .raw()
              .toBuffer({ resolveWithObject: true });
          }
        }
        expect(
          reelMovedAt64,
          `${style} wait=${waitMs}ms: reels must start moving immediately`,
        ).toBe(true);

        // In symbols style, every big-win winner (middle row 1 across all 5 reels) must travel
        // downward with its reel (~0.5 cells at 112 ms) rather than standing still at dy = 0.
        if (
          style === "symbols" &&
          openingBox &&
          beforeOpeningRaw &&
          at112OpeningRaw
        ) {
          const { width: ow, height: oh } = beforeOpeningRaw.info;
          const colBounds = [0, 1, 2, 3, 4, 5].map(
            (c) =>
              Math.floor(
                openingBox.minX + (c * (openingBox.maxX - openingBox.minX)) / 5,
              ) - openingBox.x,
          );
          const rowBounds = [0, 1, 2, 3].map(
            (r) =>
              Math.floor(
                openingBox.minY + (r * (openingBox.maxY - openingBox.minY)) / 3,
              ) - openingBox.y,
          );
          const matchedDys: number[] = [];
          for (let col = 0; col < 5; col++) {
            const match = bestVerticalShift(
              beforeOpeningRaw.data,
              at112OpeningRaw.data,
              ow,
              oh,
              colBounds,
              rowBounds,
              col,
              1,
            );
            matchedDys.push(match.bestDy);
            expect(
              match.bestDy,
              `${style} wait=${waitMs}ms reel ${col + 1}: promoted winner matched at dy=${match.bestDy}px instead of moving downward with its reel (mad@${match.bestDy}=${match.bestMad.toFixed(1)} vs mad@0=${match.madAt0.toFixed(1)})`,
            ).toBeGreaterThanOrEqual(Math.round(match.cellH * 0.25));
            expect(
              match.bestDy,
              `${style} wait=${waitMs}ms reel ${col + 1}: promoted winner shift dy=${match.bestDy}px exceeded expected roll travel`,
            ).toBeLessThanOrEqual(Math.round(match.cellH * 0.7));
            expect(
              match.madAt0 - match.bestMad,
              `${style} wait=${waitMs}ms reel ${col + 1}: winner patch must move off dy=0 rather than standing still`,
            ).toBeGreaterThan(20);
          }
        }

        // Amount must not vanish in frame 1 and must fade smoothly within 300 ms (<= 1/6 step per 16 ms).
        const startExcess = readoutSteps[0]! - emptyReadoutLuma;
        expect(
          readoutSteps[1]! - emptyReadoutLuma,
          `${style} wait=${waitMs}ms: amount must not vanish in one frame`,
        ).toBeGreaterThan(startExcess * 0.7);
        for (let i = 1; i < readoutSteps.length; i++) {
          const drop = readoutSteps[i - 1]! - readoutSteps[i]!;
          expect(
            drop,
            `${style} wait=${waitMs}ms step ${i}: drop ${drop.toFixed(2)} exceeded 1/6 of ${startExcess.toFixed(2)}`,
          ).toBeLessThanOrEqual(startExcess / 6 + 1.5);
        }
        expect(
          Math.abs(readoutSteps.at(-1)! - emptyReadoutLuma),
          `${style} wait=${waitMs}ms: amount must finish fading within 300 ms`,
        ).toBeLessThan(1.5);

        // Finish losing spin cleanly.
        for (let i = 0; i < 40; i++) {
          if (await raise.isEnabled()) break;
          await page.clock.runFor(100);
        }
        await expect(raise).toBeEnabled();
      }
    } finally {
      await dev.close();
    }
  });
}

test("symbols style dims only the reel opening behind the frame, glows winners, holds steady under reducedMotion, and keeps quiet returns plain", async ({
  page,
}) => {
  const sub = join(temp, "symbols-browser");
  await mkdir(sub, { recursive: true });
  const folder = await copyGame(sub, "sample-six");
  await shortStops(folder);
  await setWinStyle(folder, "symbols", 1);

  await page.setViewportSize({ width: 480, height: 270 });
  await page.clock.install();
  const dev = await openGame(
    page,
    folder,
    "small-win,big-win,line-win,loss,big-win",
  );
  const raise = page.getByRole("button", {
    name: "Raise the bet",
    exact: true,
  });
  const bgClip = { x: 10, y: 150, width: 60, height: 60 };
  const meanLuma = async (shot: Buffer) => {
    const { data, info } = await sharp(shot)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) {
      sum += data[i]! * 0.299 + data[i + 1]! * 0.587 + data[i + 2]! * 0.114;
    }
    return sum / (info.width * info.height);
  };
  try {
    await page.addScriptTag({
      type: "module",
      content:
        'import { game } from "/src/index.ts"; window.__symbolsGame = game;',
    });
    await page.waitForFunction(
      () => Reflect.get(window, "__symbolsGame") !== undefined,
    );
    await holdTime(page);
    const opening = await page.evaluate(() => {
      const g = Reflect.get(window, "__symbolsGame") as {
        corners: (ref: {
          scene: string;
          element: string;
        }) => readonly { x: number; y: number }[] | undefined;
      };
      const c = g.corners({ scene: "pocket-table", element: "reel-cells" });
      if (!c) throw new Error("Missing reel-cells corners");
      const xs = c.map((p) => p.x);
      const ys = c.map((p) => p.y);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      const x = Math.floor(minX);
      const y = Math.floor(minY);
      return {
        x,
        y,
        width: Math.ceil(maxX) - x,
        height: Math.ceil(maxY) - y,
        minX,
        maxX,
        minY,
        maxY,
      };
    });
    const openingClip = {
      x: opening.x,
      y: opening.y,
      width: opening.width,
      height: opening.height,
    };
    const restBg = await page.screenshot({ clip: bgClip });
    expect(
      await meanLuma(restBg),
      "background outside reel opening must be drawn (not black/empty)",
    ).toBeGreaterThan(20);

    // 1. Small win (winners on row 2, reels 0..2): darkens non-winners inside the reel opening
    // while keeping background outside untouched, every winning symbol bright above the dark
    // sheet, and a warm glow halo visible in the border ring around every winning symbol.
    // Sample at t = 1520 ms (~440 ms after reels stop): dark sheet (320 ms) and all 3 staggered
    // winner glows (170 + 260 = 430 ms) have reached full strength while top-edge sparks have not
    // yet descended into the lower bgClip.
    await startRound(page);
    await page.clock.runFor(1520);
    const smallBg = await page.screenshot({ clip: bgClip });
    const smallBgDiff = await compare(page, restBg, smallBg, zeroRect);
    expect(
      smallBgDiff.different,
      "symbols small-win must not darken background outside reel opening",
    ).toBe(0);
    const smallOpenDuringShot = await page.screenshot({ clip: openingClip });
    const smallOpenDuring = await meanLuma(smallOpenDuringShot);
    for (let i = 0; i < 40; i++) {
      if (await raise.isEnabled()) break;
      await page.clock.runFor(100);
    }
    await page.clock.runFor(800);
    const smallOpenAfterShot = await page.screenshot({ clip: openingClip });
    const smallOpenAfter = await meanLuma(smallOpenAfterShot);
    expect(
      smallOpenAfter - smallOpenDuring,
      "symbols small-win must dim the reel opening noticeably",
    ).toBeGreaterThan(20);

    const duringRaw = await sharp(smallOpenDuringShot)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const afterRaw = await sharp(smallOpenAfterShot)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const { width: ow, height: oh } = afterRaw.info;
    const colBounds = [0, 1, 2, 3, 4, 5].map(
      (c) =>
        Math.floor(opening.minX + (c * (opening.maxX - opening.minX)) / 5) -
        opening.x,
    );
    const rowBounds = [0, 1, 2, 3].map(
      (r) =>
        Math.floor(opening.minY + (r * (opening.maxY - opening.minY)) / 3) -
        opening.y,
    );
    const measureCell = (col: number, row: number) => {
      const x0 = Math.max(0, colBounds[col]! + 1);
      const x1 = Math.min(ow, colBounds[col + 1]! - 1);
      const y0 = Math.max(0, rowBounds[row]! + 1);
      const y1 = Math.min(oh, rowBounds[row + 1]! - 1);
      const cw = x1 - x0;
      const ch = y1 - y0;
      const ix0 = x0 + Math.round(cw * 0.22);
      const ix1 = x1 - Math.round(cw * 0.22);
      const iy0 = y0 + Math.round(ch * 0.22);
      const iy1 = y1 - Math.round(ch * 0.22);
      let cDuring = 0;
      let cAfter = 0;
      let warmHaloPixels = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const o = (y * ow + x) * 4;
          const rd = duringRaw.data[o]!;
          const gd = duringRaw.data[o + 1]!;
          const bd = duringRaw.data[o + 2]!;
          const ra = afterRaw.data[o]!;
          const ga = afterRaw.data[o + 1]!;
          const ba = afterRaw.data[o + 2]!;
          const ld = rd * 0.299 + gd * 0.587 + bd * 0.114;
          const la = ra * 0.299 + ga * 0.587 + ba * 0.114;
          if (x >= ix0 && x < ix1 && y >= iy0 && y < iy1) {
            cDuring += ld;
            cAfter += la;
          }
          // Additive warm glow illuminates pixels around the symbol brighter than their resting state.
          if (rd - ra > 10 && gd - ga > 6) {
            warmHaloPixels++;
          }
        }
      }
      return {
        centerRatio: cAfter > 0 ? cDuring / cAfter : 0,
        warmHaloPixels,
      };
    };

    for (let col = 0; col < 5; col++) {
      for (let row = 0; row < 3; row++) {
        const isWinner = row === 2 && col < 3;
        if (isWinner) continue;
        const m = measureCell(col, row);
        expect(
          m.centerRatio,
          `non-winning cell (reel ${col + 1}, row ${row + 1}) must be dimmed by the dark sheet`,
        ).toBeLessThan(0.65);
        expect(
          m.warmHaloPixels,
          `non-winning cell (reel ${col + 1}, row ${row + 1}) must have no glow halo`,
        ).toBe(0);
      }
    }

    for (const col of [0, 1, 2]) {
      const m = measureCell(col, 2);
      expect(
        m.centerRatio,
        `winning cell (reel ${col + 1}, row 3) must remain bright above the dark sheet (got ${(m.centerRatio * 100).toFixed(1)}% of rest)`,
      ).toBeGreaterThan(0.85);
      expect(
        m.warmHaloPixels,
        `winning cell (reel ${col + 1}, row 3) must show a warm glow halo brighter than rest around its symbol`,
      ).toBeGreaterThanOrEqual(25);
    }

    // 2. Big win + skip + layout turn cleanly.
    await startRound(page);
    await page.clock.runFor(1500);
    await page.setViewportSize({ width: 270, height: 480 });
    await page.clock.runFor(64);
    await page.keyboard.press("Space");
    await page.clock.runFor(128);
    await expect(raise).toBeEnabled();
    await page.setViewportSize({ width: 480, height: 270 });
    await page.clock.runFor(64);

    // 3. Quiet return <= bet (line-win): plain box only, no dark sheet dimming inside opening.
    await startRound(page);
    await page.clock.runFor(1150);
    const quietDuring = await meanLuma(
      await page.screenshot({ clip: openingClip }),
    );
    for (let i = 0; i < 30; i++) {
      if (await raise.isEnabled()) break;
      await page.clock.runFor(100);
    }
    await page.clock.runFor(800);
    const quietAfter = await meanLuma(
      await page.screenshot({ clip: openingClip }),
    );
    expect(
      quietAfter - quietDuring,
      "quiet <= bet return in symbols style must not draw a dark sheet",
    ).toBeLessThan(3);

    // 4. Loss: settles cleanly with zero dimming.
    await startRound(page);
    for (let i = 0; i < 30; i++) {
      if (await raise.isEnabled()) break;
      await page.clock.runFor(100);
    }
    await expect(raise).toBeEnabled();

    // 5. reducedMotion: sheet and steady glow stay completely still once lit.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await startRound(page);
    await page.clock.runFor(1500);
    const steadyA = await page.screenshot({ clip: openingClip });
    const steadyLuma = await meanLuma(steadyA);
    expect(
      steadyLuma,
      "symbols reducedMotion opening must be drawn (not black/empty)",
    ).toBeGreaterThan(20);
    expect(
      smallOpenAfter - steadyLuma,
      "symbols reducedMotion must still show the dark sheet",
    ).toBeGreaterThan(15);
    await page.clock.runFor(256);
    const steadyB = await page.screenshot({ clip: openingClip });
    const steadyDiff = await compare(page, steadyA, steadyB, zeroRect);
    expect(
      steadyDiff.different,
      "symbols style under reducedMotion must hold steady without pulsing",
    ).toBe(0);
  } finally {
    await dev.close();
  }
});

test("symbols style promotes pictureless winners bright above the dark sheet in both layouts while losers stay dark", async ({
  page,
}) => {
  const sub = join(temp, "symbols-pictureless");
  await mkdir(sub, { recursive: true });
  const folder = await copyGame(sub, "sample-six");
  await shortStops(folder);
  await setWinStyle(folder, "symbols", 1);

  // Move high-1's picture in scene.json to a name unknown to the math so big-win's five
  // high-1 winners draw as plain shapes with their name instead of a stored picture.
  const scenePath = join(folder, "scene/scene.json");
  const sceneRaw = await readFile(scenePath, "utf8");
  const renamedScene = sceneRaw.replaceAll('"high-1"', '"unknown-picture-sym"');
  expect(renamedScene).not.toBe(sceneRaw);
  await writeFile(scenePath, renamedScene);

  await page.setViewportSize({ width: 480, height: 270 });
  await page.clock.install();
  const dev = await openGame(page, folder, "big-win,big-win");
  const raise = page.getByRole("button", {
    name: "Raise the bet",
    exact: true,
  });
  try {
    await page.addScriptTag({
      type: "module",
      content:
        'import { game } from "/src/index.ts"; window.__picturelessGame = game;',
    });
    await page.waitForFunction(
      () => Reflect.get(window, "__picturelessGame") !== undefined,
    );
    await holdTime(page);
    await drawLess(page);

    for (const [layout, viewport] of [
      ["landscape", { width: 480, height: 270 }],
      ["portrait", { width: 270, height: 480 }],
    ] as const) {
      await page.setViewportSize(viewport);
      const readOpening = () =>
        page.evaluate(() => {
          const g = Reflect.get(window, "__picturelessGame") as {
            corners: (ref: {
              scene: string;
              element: string;
            }) => readonly { x: number; y: number }[] | undefined;
          };
          const c = g.corners({ scene: "pocket-table", element: "reel-cells" });
          if (!c) return undefined;
          const xs = c.map((p) => p.x);
          const ys = c.map((p) => p.y);
          const minX = Math.min(...xs);
          const maxX = Math.max(...xs);
          const minY = Math.min(...ys);
          const maxY = Math.max(...ys);
          const x = Math.floor(minX);
          const y = Math.floor(minY);
          return {
            x,
            y,
            width: Math.ceil(maxX) - x,
            height: Math.ceil(maxY) - y,
            minX,
            maxX,
            minY,
            maxY,
          };
        });
      let opening = await readOpening();
      for (let i = 0; i < 40; i++) {
        await page.clock.runFor(32);
        opening = await readOpening();
        if (
          opening &&
          opening.minX >= 0 &&
          opening.maxX <= viewport.width &&
          opening.minY >= 0 &&
          opening.maxY <= viewport.height &&
          (layout === "landscape"
            ? opening.minX > 80
            : opening.minX < 80 && opening.minY > 80)
        ) {
          break;
        }
      }
      if (!opening) throw new Error(`Missing reel-cells corners in ${layout}`);
      expect(
        opening.maxX,
        `${layout} opening must fit viewport width`,
      ).toBeLessThanOrEqual(viewport.width);
      expect(
        opening.maxY,
        `${layout} opening must fit viewport height`,
      ).toBeLessThanOrEqual(viewport.height);
      const clip = {
        x: opening.x,
        y: opening.y,
        width: opening.width,
        height: opening.height,
      };

      await startRound(page);
      await page.clock.runFor(1700);
      const duringRaw = await sharp(await page.screenshot({ clip }))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

      for (let i = 0; i < 60; i++) {
        if (await raise.isEnabled()) break;
        await page.clock.runFor(100);
      }
      await expect(raise).toBeEnabled();
      await page.clock.runFor(800);
      const afterRaw = await sharp(await page.screenshot({ clip }))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

      const { width: ow, height: oh } = afterRaw.info;
      const colBounds = [0, 1, 2, 3, 4, 5].map(
        (c) =>
          Math.floor(opening.minX + (c * (opening.maxX - opening.minX)) / 5) -
          opening.x,
      );
      const rowBounds = [0, 1, 2, 3].map(
        (r) =>
          Math.floor(opening.minY + (r * (opening.maxY - opening.minY)) / 3) -
          opening.y,
      );

      for (let col = 0; col < 5; col++) {
        for (let row = 0; row < 3; row++) {
          const x0 = Math.max(0, colBounds[col]! + 1);
          const x1 = Math.min(ow, colBounds[col + 1]! - 1);
          const y0 = Math.max(0, rowBounds[row]! + 1);
          const y1 = Math.min(oh, rowBounds[row + 1]! - 1);
          const cw = x1 - x0;
          const ch = y1 - y0;
          const ix0 = x0 + Math.round(cw * 0.22);
          const ix1 = x1 - Math.round(cw * 0.22);
          const iy0 = y0 + Math.round(ch * 0.22);
          const iy1 = y1 - Math.round(ch * 0.22);
          let cDuring = 0;
          let cAfter = 0;
          for (let y = iy0; y < iy1; y++) {
            for (let x = ix0; x < ix1; x++) {
              const o = (y * ow + x) * 4;
              cDuring +=
                duringRaw.data[o]! * 0.299 +
                duringRaw.data[o + 1]! * 0.587 +
                duringRaw.data[o + 2]! * 0.114;
              cAfter +=
                afterRaw.data[o]! * 0.299 +
                afterRaw.data[o + 1]! * 0.587 +
                afterRaw.data[o + 2]! * 0.114;
            }
          }
          const ratio = cAfter > 0 ? cDuring / cAfter : 0;
          if (row === 1) {
            expect(
              ratio,
              `${layout}: pictureless winner (reel ${col + 1}, row 2) must stand bright above the dark sheet (got ${(ratio * 100).toFixed(1)}% of rest)`,
            ).toBeGreaterThan(0.85);
          } else {
            expect(
              ratio,
              `${layout}: losing cell (reel ${col + 1}, row ${row + 1}) must stay dimmed under the dark sheet (got ${(ratio * 100).toFixed(1)}% of rest)`,
            ).toBeLessThan(0.65);
          }
        }
      }
    }
  } finally {
    await dev.close();
  }
});
