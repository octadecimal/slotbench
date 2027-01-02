import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createSocket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyArchive } from "@emotiona/consumer";
import { expect, test, type Page } from "@playwright/test";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkRecordedRound } from "mechanaria-engine-core/wire";
import sharp from "sharp";
import { createServer as vite, type ViteDevServer } from "vite";
import { boxesLook, copyGame, session } from "./game-folder.ts";
import { compare } from "./pictures.ts";
import { createServer, freePort } from "./server.ts";
import { listenToSpeakers, soundsInOrder } from "./speakers.ts";
import { drawLess, holdTime, startRound } from "./time.ts";

declare global {
  interface Window {
    __plGame?: {
      stage: {
        listen(
          cb: (event: string, data: Record<string, unknown>) => void,
        ): () => void;
        read(field: string, target?: Record<string, unknown>): unknown;
      };
      texts(): readonly string[];
      corners(ref: {
        scene: string;
        element: string;
      }): readonly { x: number; y: number }[] | undefined;
      motionState?: (sceneId: string) =>
        | {
            readonly pictures: Readonly<Record<string, string>>;
            readonly rigTopY: Readonly<Record<string, number>>;
            readonly particles: number;
            readonly clips: readonly {
              readonly clip: string;
              readonly elapsed: number;
            }[];
          }
        | undefined;
    };
    __plEnds?: { clip: string; at: number }[];
    __plStart?: number;
  }
}

const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);

/** When the last reel of Sample Six is at rest: its first stop, four gaps and the knock. */
const spinEndMs = 1049 + 4 * 286 + 170;
const compact = { width: 800, height: 450 } as const;
const figureView = { width: 480, height: 270 } as const;
const figureShirt = { x: 385, y: 147 } as const;

/** Slower animation frames for tests that only check a static peak at high DPR (e.g. 3x). */
async function drawEvery(page: Page, intervalMs: number) {
  const slower = (ms: number) => {
    const cancel = window.cancelAnimationFrame.bind(window);
    const waiting = new Set<number>();
    window.requestAnimationFrame = (draw) => {
      const id = window.setTimeout(() => {
        waiting.delete(id);
        draw(performance.now());
      }, ms);
      waiting.add(id);
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      if (waiting.delete(id)) window.clearTimeout(id);
      else cancel(id);
    };
  };
  await page.addInitScript(slower, intervalMs);
  await page.evaluate(slower, intervalMs);
}

type RawImage = {
  data: Buffer;
  info: { width: number; height: number; channels: number };
};

type Rect = { x: number; y: number; width: number; height: number };

let workerTemp: string;
let serverPort: string;
let server: ReturnType<typeof createServer> | undefined;
let s6Folder: string;
let s6ArFolder: string;
let plFolder: string;
const devServers = new Map<string, ViteDevServer>();

async function startClient(folder: string, cacheKey: string) {
  const previous = process.env.MECHANARIA_GAME;
  const previousPort = process.env.MECHANARIA_SERVER_PORT;
  process.env.MECHANARIA_GAME = folder;
  process.env.MECHANARIA_SERVER_PORT = serverPort;
  try {
    const dev = await vite({
      configFile,
      cacheDir: join(workerTemp, `vite-${cacheKey}`),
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

async function clientUrl(folder: string, cacheKey: string) {
  let dev = devServers.get(cacheKey);
  if (!dev) {
    dev = await startClient(folder, cacheKey);
    devServers.set(cacheKey, dev);
  }
  const url = dev.resolvedUrls?.local[0];
  if (!url) throw new Error(`Vite server for ${cacheKey} has no local URL.`);
  return url;
}

async function startGameServer(game: string, rounds: string) {
  if (server) await server.end();
  server = createServer(serverPort);
  await server.start({ game, rounds });
  return server;
}

async function prepareSampleSixRounds(folder: string) {
  const bytes = await readFile(join(folder, "math/sample-six.tar"));
  const verified = verifyArchive(bytes);
  if (!verified.ok) throw new Error("Bad archive");
  const rounds = verified.archive.rounds.map((r) =>
    mustPass("round", checkRecordedRound(r)),
  );
  const find = (
    pred: (r: (typeof rounds)[number]) => boolean,
    label: string,
  ) => {
    const found = rounds.find(pred);
    if (!found) throw new Error(`Missing ${label} round in sample-six.tar`);
    return found;
  };
  const acceptedCount = (r: (typeof rounds)[number]) => {
    const ev = r.events.find((e) => e.payload.kind === "win-rules-evaluated");
    if (ev?.payload.kind !== "win-rules-evaluated") return 0;
    return ev.payload.candidates.filter((c) => c.disposition === "accepted")
      .length;
  };

  await Promise.all([
    writeFile(
      join(folder, "math/rounds/small.json"),
      JSON.stringify(
        find(
          (r) =>
            BigInt(r.total) > BigInt(r.wager) &&
            Number(r.total) / Number(r.wager) < 3 &&
            acceptedCount(r) === 1,
          "small",
        ),
      ),
    ),
    writeFile(
      join(folder, "math/rounds/medium.json"),
      JSON.stringify(
        find(
          (r) =>
            Number(r.total) / Number(r.wager) >= 3 &&
            Number(r.total) / Number(r.wager) < 8 &&
            acceptedCount(r) === 1,
          "medium",
        ),
      ),
    ),
    writeFile(
      join(folder, "math/rounds/big.json"),
      JSON.stringify(
        find(
          (r) =>
            Number(r.total) / Number(r.wager) >= 8 && acceptedCount(r) === 1,
          "big",
        ),
      ),
    ),
    writeFile(
      join(folder, "math/rounds/multi2.json"),
      JSON.stringify(find((r) => acceptedCount(r) === 2, "multi2")),
    ),
    writeFile(
      join(folder, "math/rounds/highest.json"),
      JSON.stringify(
        rounds.reduce((best, cur) =>
          BigInt(cur.total) > BigInt(best.total) ? cur : best,
        ),
      ),
    ),
    ...(rounds[0]
      ? [
          writeFile(
            join(folder, "math/rounds/loss.json"),
            JSON.stringify(rounds[0]),
          ),
        ]
      : []),
    ...(rounds[188]
      ? [
          writeFile(
            join(folder, "math/rounds/r188.json"),
            JSON.stringify(rounds[188]),
          ),
        ]
      : []),
    ...(rounds[265]
      ? [
          writeFile(
            join(folder, "math/rounds/r265.json"),
            JSON.stringify(rounds[265]),
          ),
        ]
      : []),
  ]);
}

async function preparePocketLinesRounds(folder: string) {
  const bytes = await readFile(join(folder, "math/pocket-lines.tar"));
  const verified = verifyArchive(bytes);
  if (!verified.ok) throw new Error("Bad pocket-lines archive");
  const rounds = verified.archive.rounds.map((r) =>
    mustPass("round", checkRecordedRound(r)),
  );
  const acceptedCount = (r: (typeof rounds)[number]) => {
    const ev = r.events.find((e) => e.payload.kind === "win-rules-evaluated");
    if (ev?.payload.kind !== "win-rules-evaluated") return 0;
    return ev.payload.candidates.filter((c) => c.disposition === "accepted")
      .length;
  };
  const small = rounds.find(
    (r) =>
      BigInt(r.total) > BigInt(r.wager) &&
      Number(r.total) / Number(r.wager) < 3 &&
      acceptedCount(r) === 1,
  );
  const medium = rounds.find(
    (r) => Number(r.total) / Number(r.wager) >= 3 && acceptedCount(r) === 1,
  );
  const multi2 = rounds.find(
    (r) =>
      Number(r.total) / Number(r.wager) >= 3 &&
      Number(r.total) / Number(r.wager) < 8 &&
      acceptedCount(r) === 2,
  );
  if (!small || !medium || !multi2) {
    throw new Error("Missing pocket-lines rounds");
  }
  await Promise.all([
    writeFile(join(folder, "math/rounds/small.json"), JSON.stringify(small)),
    writeFile(join(folder, "math/rounds/medium.json"), JSON.stringify(medium)),
    writeFile(join(folder, "math/rounds/multi2.json"), JSON.stringify(multi2)),
  ]);
}

/** Starts a spin and verifies no previous or current round on the server was voided. */
async function startVerifiedSpin(
  page: Page,
  srv: ReturnType<typeof createServer>,
) {
  const closedBefore = srv.closed();
  expect(closedBefore.every((r) => r.as === "settled")).toBe(true);
  await startRound(page);
}

function assertAllSettled(
  srv: ReturnType<typeof createServer>,
  expectedCount: number,
) {
  const closed = srv.closed();
  expect(closed.map((r) => r.as)).toEqual(
    Array.from({ length: expectedCount }, () => "settled"),
  );
  return closed;
}

async function grabRaw(page: Page, clip?: Rect): Promise<RawImage> {
  const buf = await page.screenshot(clip ? { clip } : {});
  return sharp(buf).raw().toBuffer({ resolveWithObject: true });
}

function pixelAt(img: RawImage, x: number, y: number) {
  const i = (y * img.info.width + x) * img.info.channels;
  return [img.data[i]!, img.data[i + 1]!, img.data[i + 2]!] as const;
}

function countDiffPixels(a: RawImage, b: RawImage, tolerance = 0): number {
  let diff = 0;
  const ch = a.info.channels;
  for (let i = 0; i < a.data.length; i += ch) {
    if (
      Math.abs(a.data[i]! - b.data[i]!) > tolerance ||
      Math.abs(a.data[i + 1]! - b.data[i + 1]!) > tolerance ||
      Math.abs(a.data[i + 2]! - b.data[i + 2]!) > tolerance
    ) {
      diff++;
    }
  }
  return diff;
}

async function samplePixel(page: Page, x: number, y: number) {
  const raw = await grabRaw(page, { x, y, width: 4, height: 4 });
  return pixelAt(raw, 0, 0);
}

function countGoldIn(img: RawImage, rect: Rect) {
  let count = 0;
  const maxY = Math.min(img.info.height, rect.y + rect.height);
  const maxX = Math.min(img.info.width, rect.x + rect.width);
  for (let y = rect.y; y < maxY; y++) {
    for (let x = rect.x; x < maxX; x++) {
      const i = (y * img.info.width + x) * img.info.channels;
      if (
        img.data[i]! > 220 &&
        img.data[i + 1]! > 180 &&
        img.data[i + 2]! < 100
      ) {
        count++;
      }
    }
  }
  return count;
}

function countWhiteIn(img: RawImage, rect: Rect) {
  let count = 0;
  const maxY = Math.min(img.info.height, rect.y + rect.height);
  const maxX = Math.min(img.info.width, rect.x + rect.width);
  for (let y = rect.y; y < maxY; y++) {
    for (let x = rect.x; x < maxX; x++) {
      const i = (y * img.info.width + x) * img.info.channels;
      if (
        img.data[i]! > 180 &&
        img.data[i + 1]! > 180 &&
        img.data[i + 2]! > 180
      ) {
        count++;
      }
    }
  }
  return count;
}

function cropRect(img: RawImage, rect: Rect): Buffer {
  const { width, channels } = img.info;
  const out = Buffer.allocUnsafe(rect.width * rect.height * channels);
  for (let row = 0; row < rect.height; row++) {
    const srcStart = ((rect.y + row) * width + rect.x) * channels;
    img.data.copy(
      out,
      row * rect.width * channels,
      srcStart,
      srcStart + rect.width * channels,
    );
  }
  return out;
}

/** Locates the strongest gold win-box outline pixel inside `rect` that rose over `baseline`. */
function findGoldPixel(img: RawImage, rect: Rect, baseline?: RawImage) {
  let bestScore = -1;
  let best = { x: rect.x, y: rect.y };
  const maxY = Math.min(img.info.height, rect.y + rect.height);
  const maxX = Math.min(img.info.width, rect.x + rect.width);
  for (let y = rect.y; y < maxY; y++) {
    for (let x = rect.x; x < maxX; x++) {
      const i = (y * img.info.width + x) * img.info.channels;
      const r = img.data[i]!;
      const g = img.data[i + 1]!;
      const b = img.data[i + 2]!;
      const baseR = baseline ? pixelAt(baseline, x, y)[0] : 0;
      if (r > 200 && g > 175 && r - b > 35 && (!baseline || r - baseR > 80)) {
        const score = r + g - 2 * b;
        if (score > bestScore) {
          bestScore = score;
          best = { x, y };
        }
      }
    }
  }
  expect(bestScore, "gold box pixel found").toBeGreaterThan(0);
  return best;
}

function detectPlate(restRaw: RawImage, labelThreshold = 160) {
  let plateLeft = restRaw.info.width;
  let plateRight = 0;
  let plateTop = restRaw.info.height;
  let plateBottom = 0;
  for (let y = 0; y < restRaw.info.height; y++) {
    for (let x = 0; x < restRaw.info.width; x++) {
      const i = (y * restRaw.info.width + x) * restRaw.info.channels;
      const r = restRaw.data[i]!;
      const g = restRaw.data[i + 1]!;
      const b = restRaw.data[i + 2]!;
      // Plate border is bright teal-green (g > 110, r < 110, b > 90).
      if (g > 110 && r < 110 && b > 90 && g - r > 35) {
        if (x < plateLeft) plateLeft = x;
        if (x > plateRight) plateRight = x;
        if (y < plateTop) plateTop = y;
        if (y > plateBottom) plateBottom = y;
      }
    }
  }
  expect(plateBottom).toBeGreaterThan(plateTop);
  expect(plateRight).toBeGreaterThan(plateLeft);

  const plateMidY = Math.floor((plateTop + plateBottom) / 2);
  let labelMaxY = plateTop;
  for (let y = plateTop; y <= plateMidY; y++) {
    for (let x = plateLeft; x <= plateRight; x++) {
      const i = (y * restRaw.info.width + x) * restRaw.info.channels;
      if (
        restRaw.data[i]! > labelThreshold &&
        restRaw.data[i + 1]! > labelThreshold &&
        restRaw.data[i + 2]! > labelThreshold
      ) {
        if (y > labelMaxY) labelMaxY = y;
      }
    }
  }
  const midX = Math.floor((plateLeft + plateRight) / 2);
  let innerBottom = plateBottom;
  for (let y = plateBottom; y >= plateTop; y--) {
    const [r, g, b] = pixelAt(restRaw, midX, y);
    if (g > 110 && r < 110 && b > 90 && g - r > 35) {
      innerBottom = y - 1;
    } else if (innerBottom < plateBottom) {
      break;
    }
  }
  return {
    plateLeft,
    plateRight,
    plateTop,
    plateBottom,
    innerBottom,
    labelMaxY,
  };
}

function measureAmountBox(
  restRaw: RawImage,
  peakRaw: RawImage,
  plate: ReturnType<typeof detectPlate>,
  inkThreshold = 150,
  margin = 12,
) {
  const { plateLeft, plateRight, plateBottom, innerBottom, labelMaxY } = plate;
  const { data, info } = peakRaw;
  const scanLeft = Math.max(0, plateLeft - margin);
  const scanRight = Math.min(info.width - 1, plateRight + margin);
  const scanBottom = Math.min(info.height - 1, plateBottom + margin);
  let minX = info.width;
  let maxX = 0;
  let minY = info.height;
  let maxY = 0;
  for (let y = labelMaxY; y <= scanBottom; y++) {
    for (let x = scanLeft; x <= scanRight; x++) {
      const i = (y * info.width + x) * info.channels;
      const insideInterior =
        x > plateLeft && x < plateRight && y <= innerBottom;
      const changed =
        Math.max(
          Math.abs(data[i]! - restRaw.data[i]!),
          Math.abs(data[i + 1]! - restRaw.data[i + 1]!),
          Math.abs(data[i + 2]! - restRaw.data[i + 2]!),
        ) > 35;
      const isLabelPixel =
        y <= labelMaxY &&
        restRaw.data[i]! > 150 &&
        restRaw.data[i + 1]! > 150 &&
        restRaw.data[i + 2]! > 150;
      if (
        !isLabelPixel &&
        data[i]! > inkThreshold &&
        data[i + 1]! > inkThreshold &&
        data[i + 2]! > inkThreshold &&
        (insideInterior || changed)
      ) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { minX, maxX, minY, maxY };
}

async function openGame(
  page: Page,
  url: string,
  viewport: { width: number; height: number },
  options?: { listenSpeakers?: boolean; reducedMotion?: boolean },
) {
  if (options?.reducedMotion) {
    await page.emulateMedia({ reducedMotion: "reduce" });
  }
  if (options?.listenSpeakers) {
    await listenToSpeakers(page);
  }
  await page.setViewportSize(viewport);
  await page.clock.install();
  const ready = session(page);
  await page.goto(url);
  await ready;
  const up = page.getByRole("button", { name: "Raise the bet" });
  await expect(up).toBeEnabled();
  return up;
}

test.beforeAll(async () => {
  serverPort = await freePort();
  workerTemp = await mkdtemp(join(tmpdir(), "mechanaria-sizes-worker-"));
  const s6Root = join(workerTemp, "s6");
  const s6ArRoot = join(workerTemp, "s6-ar");
  const plRoot = join(workerTemp, "pl");
  await Promise.all([
    mkdir(s6Root, { recursive: true }),
    mkdir(s6ArRoot, { recursive: true }),
    mkdir(plRoot, { recursive: true }),
  ]);
  [s6Folder, s6ArFolder, plFolder] = await Promise.all([
    copyGame(s6Root, "sample-six"),
    copyGame(s6ArRoot, "sample-six"),
    copyGame(plRoot, "pocket-lines"),
  ]);
  // These tests time and look at the gold boxes and their sheet.
  await Promise.all([boxesLook(s6Folder), boxesLook(s6ArFolder)]);
  await Promise.all([
    prepareSampleSixRounds(s6Folder),
    preparePocketLinesRounds(plFolder),
  ]);
  await Promise.all(
    [
      "small.json",
      "medium.json",
      "big.json",
      "multi2.json",
      "highest.json",
      "loss.json",
      "r188.json",
      "r265.json",
    ].map(async (file) =>
      writeFile(
        join(s6ArFolder, "math/rounds", file),
        await readFile(join(s6Folder, "math/rounds", file)),
      ),
    ),
  );
  const arGamePath = join(s6ArFolder, "game.json");
  const arGame = JSON.parse(await readFile(arGamePath, "utf8")) as {
    text: Record<string, Record<string, string>>;
  };
  arGame.text["ar"] = { ...arGame.text["en"], win: "ربح" };
  await writeFile(arGamePath, JSON.stringify(arGame));
  await clientUrl(s6Folder, "s6");
});

test.afterEach(async () => {
  if (server) {
    await server.end();
    server = undefined;
  }
});

test.afterAll(async () => {
  await Promise.all([...devServers.values()].map((dev) => dev.close()));
  devServers.clear();
  await rm(workerTemp, { recursive: true, force: true });
});

async function assertWinLengthAndSheet(
  page: Page,
  roundName: "small" | "medium" | "big" | "multi2",
  expectedMs: number,
  expectedSheet: number,
  steps: number,
) {
  const srv = await startGameServer(s6Folder, roundName);
  const url = await clientUrl(s6Folder, "s6");
  const up = await openGame(page, url, figureView, { listenSpeakers: true });
  const down = page.getByRole("button", { name: "Lower the bet" });
  await up.dispatchEvent("click");
  await expect(down).toBeEnabled();

  // Proportional to 1200x675 at 480x270 (scale 0.4).
  const bgPoint = { x: 16, y: 48 };
  const reelsRect = { x: 96, y: 48, width: 280, height: 144 };
  const restRaw = await grabRaw(page);
  const restBg = pixelAt(restRaw, bgPoint.x, bgPoint.y);
  const lineWinCount = async () =>
    (await soundsInOrder(page)).filter((id) => id === "line-win").length;

  await holdTime(page);
  await startVerifiedSpin(page, srv);
  await page.clock.runFor(2000);
  // Step 16 ms until reels rest and the first line-win box starts.
  for (let i = 0; i < 55 && (await lineWinCount()) === 0; i++) {
    await page.clock.runFor(16);
  }
  expect(await lineWinCount(), `${roundName} line-win started`).toBeGreaterThan(
    0,
  );
  const winStart = await page.evaluate(() => Date.now());
  await expect(up).toBeDisabled();

  // Capture every 16 ms frame during box arrival (0..112 ms) and every 16 ms through 368 ms
  // on small wins (proving background never moves); for medium/big/multi2, step every 3rd
  // frame (48 ms) from 112..368 ms after boxes have arrived.
  const firstFrame = await grabRaw(page);
  let prevBg = pixelAt(firstFrame, bgPoint.x, bgPoint.y);
  let lastRaw: RawImage = firstFrame;
  let t = 0;
  while (t < 368) {
    const stepMs = expectedSheet === 0 || t < 112 ? 16 : Math.min(48, 368 - t);
    await page.clock.runFor(stepMs);
    t += stepMs;
    const frame = await grabRaw(page);
    lastRaw = frame;
    const nextBg = pixelAt(frame, bgPoint.x, bgPoint.y);
    if (expectedSheet === 0) {
      const drift = Math.max(
        Math.abs(nextBg[0] - restBg[0]),
        Math.abs(nextBg[1] - restBg[1]),
        Math.abs(nextBg[2] - restBg[2]),
      );
      expect(
        drift,
        `${roundName} background changed at ${t} ms (${restBg.join(",")} -> ${nextBg.join(",")})`,
      ).toBeLessThanOrEqual(2);
    } else {
      const maxJump = Math.max(
        Math.abs(nextBg[0] - prevBg[0]),
        Math.abs(nextBg[1] - prevBg[1]),
        Math.abs(nextBg[2] - prevBg[2]),
      );
      const allowedJump = stepMs <= 16 ? 12 : 28;
      expect(maxJump, `${roundName} sheet jump at ${t} ms`).toBeLessThanOrEqual(
        allowedJump,
      );
    }
    prevBg = nextBg;
  }

  // Verify the default gilded gold box appeared at `goldPt` over `firstFrame`.
  const goldPt = findGoldPixel(lastRaw, reelsRect, firstFrame);
  const startGoldR = pixelAt(firstFrame, goldPt.x, goldPt.y)[0];
  const fullGoldR = pixelAt(lastRaw, goldPt.x, goldPt.y)[0];
  const goldSpan = fullGoldR - startGoldR;
  expect(goldSpan, `${roundName} gold box contrast`).toBeGreaterThan(80);

  const expectedBlue = Math.round(restBg[2] * (1 - expectedSheet));
  expect(
    Math.abs(prevBg[2] - expectedBlue),
    `${roundName} sheet blue ${prevBg[2]} vs ${expectedBlue}`,
  ).toBeLessThanOrEqual(6);

  // Within one 16 ms frame per step (each line + count) of expectedMs from reels rest.
  const elapsedSoFar = (await page.evaluate(() => Date.now())) - winStart;
  await page.clock.runFor(expectedMs - elapsedSoFar - 16);
  await expect(up).toBeDisabled();
  let finishedAt = -1;
  for (let i = 0; i < steps + 4; i++) {
    await page.clock.runFor(16);
    if (await up.isEnabled()) {
      finishedAt = (await page.evaluate(() => Date.now())) - winStart;
      break;
    }
  }
  expect(finishedAt, `${roundName} finished`).toBeGreaterThanOrEqual(
    expectedMs,
  );
  expect(finishedAt, `${roundName} frame budget`).toBeLessThanOrEqual(
    expectedMs + steps * 16,
  );
  const closed = assertAllSettled(srv, 1);
  expect(BigInt(closed[0]!.bet)).toBeGreaterThan(100n);
}

const compactWinRect: Rect = { x: 480, y: 405, width: 100, height: 28 };

async function assertCleanSettledCompact(
  page: Page,
  restBg: readonly [number, number, number],
  restShirt: readonly [number, number, number],
  label: string,
) {
  // Single picture: read background, figure shirt, reels region, and Win readout together.
  const raw = await grabRaw(page);
  const bg = pixelAt(raw, 27, 80);
  expect(
    Math.abs(bg[2] - restBg[2]),
    `${label}: sheet cleared`,
  ).toBeLessThanOrEqual(3);
  const shirt = pixelAt(raw, 641, 245);
  expect(
    Math.abs(shirt[0] - restShirt[0]),
    `${label}: resting figure`,
  ).toBeLessThanOrEqual(4);
  expect(
    countGoldIn(raw, { x: 160, y: 80, width: 467, height: 240 }),
    `${label}: no gold boxes left`,
  ).toBe(0);
  expect(
    countWhiteIn(raw, compactWinRect),
    `${label}: paid amount visible`,
  ).toBeGreaterThan(20);
  return cropRect(raw, compactWinRect);
}

test.describe("wins in three sizes", () => {
  test("small win lasts 1.3 s at a raised bet with gold boxes and no dark sheet", async ({
    page,
  }) => {
    await assertWinLengthAndSheet(page, "small", 1300, 0, 2);
  });

  test("medium win lasts 2.2 s at a raised bet with smooth 22% dark sheet and gold boxes", async ({
    page,
  }) => {
    await assertWinLengthAndSheet(page, "medium", 2200, 0.22, 2);
  });

  test("big win lasts 2.7 s at a raised bet with smooth 46% dark sheet and gold boxes", async ({
    page,
  }) => {
    await assertWinLengthAndSheet(page, "big", 2700, 0.46, 2);
  });

  test("two-line medium win lasts 2.8 s at a raised bet with smooth 22% dark sheet and gold boxes", async ({
    page,
  }) => {
    await assertWinLengthAndSheet(page, "multi2", 2800, 0.22, 3);
  });

  test("second line of round 188 stands open from the win's start and takes over without a jump", async ({
    page,
  }) => {
    // Each line stands for 1500 ms here, so that a whole pulse of the glow behind a winner,
    // 880 ms, fits into each line once it has settled.
    const folder = join(workerTemp, "s6-long-lines");
    await cp(s6Folder, folder, { recursive: true });
    const gamePath = join(folder, "game.json");
    const doc = JSON.parse(await readFile(gamePath, "utf8")) as {
      frontend: {
        children: { winPresentation: { settings: Record<string, unknown> } };
      };
    };
    doc.frontend.children.winPresentation.settings["timeForEachWin"] = 1500;
    await writeFile(gamePath, JSON.stringify(doc, null, 2));
    const srv = await startGameServer(folder, "r188");
    const url = await clientUrl(folder, "s6-long-lines");
    const up = await openGame(page, url, figureView, { listenSpeakers: true });
    const restRaw = await grabRaw(page);
    const lineWinCount = async () =>
      (await soundsInOrder(page)).filter((id) => id === "line-win").length;

    // Sample points at 480x270 (0.4 of 1200x675):
    // [0,1] new cell (160, 110); [0,2] old cell (160, 158); [0,0] losing cell (160, 62).
    const newPt = { x: 160, y: 110 };
    const oldPt = { x: 160, y: 158 };
    const losePt = { x: 160, y: 62 };
    const colorAt = (frame: RawImage, { x, y }: { x: number; y: number }) =>
      pixelAt(frame, x, y);
    const apart = (one: readonly number[], other: readonly number[]) =>
      Math.max(...[0, 1, 2].map((c) => Math.abs(one[c]! - other[c]!)));
    /** The least and the most of each channel of the old cell over one pulse. */
    const onePulse = async () => {
      const seen: (readonly number[])[] = [];
      for (let t = 0; t < 880; t += 16) {
        await page.clock.runFor(16);
        seen.push(colorAt(await grabRaw(page), oldPt));
      }
      return {
        low: [0, 1, 2].map((c) => Math.min(...seen.map((one) => one[c]!))),
        high: [0, 1, 2].map((c) => Math.max(...seen.map((one) => one[c]!))),
      };
    };
    const untilChime = async (count: number) => {
      for (let i = 0; i < 250 && (await lineWinCount()) < count; i++) {
        await page.clock.runFor(16);
      }
      expect(await lineWinCount()).toBe(count);
    };

    await holdTime(page);
    await startVerifiedSpin(page, srv);
    await page.clock.runFor(2000);

    // The win opens both lines at once: line 2's cell stays as it landed, while the sheet
    // comes over a cell that lost.
    await untilChime(1);
    const landed = await grabRaw(page);
    let before = landed;
    for (let t = 16; t <= 560; t += 16) {
      await page.clock.runFor(16);
      const frame = await grabRaw(page);
      expect(
        apart(colorAt(frame, newPt), colorAt(landed, newPt)),
        `round 188 new cell [0,1] changed at +${t} ms of the win`,
      ).toBeLessThanOrEqual(2);
      expect(
        apart(colorAt(frame, losePt), colorAt(before, losePt)),
        `round 188 losing cell [0,0] jumped at +${t} ms of the win`,
      ).toBeLessThanOrEqual(8);
      before = frame;
    }
    expect(
      colorAt(landed, losePt)[1] - colorAt(before, losePt)[1],
    ).toBeGreaterThanOrEqual(15);

    // Line 1 by itself, once settled.
    await untilChime(2);
    await page.clock.runFor(272);
    const lineOne = await onePulse();
    await page.clock.runFor(1408 - 272 - 880);
    const beforeLine2 = await grabRaw(page);
    const startNew = colorAt(beforeLine2, newPt);
    const startLose = colorAt(beforeLine2, losePt);

    // Step every 16 ms until line 2 starts and through its 160 ms opening + box dimming.
    const frames: RawImage[] = [beforeLine2];
    for (let t = 16; t <= 368; t += 16) {
      await page.clock.runFor(16);
      frames.push(await grabRaw(page));
    }
    expect(await lineWinCount()).toBe(3);
    const lineTwo = await onePulse();
    // The old cell is not held against one picture: the glow behind it pulses, so it is held
    // between its darkest with line 2 and its lightest with line 1, and may not jump.
    for (let i = 1; i < frames.length; i++) {
      const cur = colorAt(frames[i]!, oldPt);
      const label = `round 188 old cell [0,2] at +${i * 16} ms of the handover`;
      expect(
        apart(cur, colorAt(frames[i - 1]!, oldPt)),
        label,
      ).toBeLessThanOrEqual(8);
      for (const c of [0, 1, 2]) {
        expect(cur[c]!, label).toBeGreaterThanOrEqual(lineTwo.low[c]! - 3);
        expect(cur[c]!, label).toBeLessThanOrEqual(lineOne.high[c]! + 3);
      }
      expect(
        apart(colorAt(frames[i]!, newPt), startNew),
        `round 188 new cell [0,1] at +${i * 16} ms of the handover`,
      ).toBeLessThanOrEqual(2);
      expect(
        apart(colorAt(frames[i]!, losePt), startLose),
        `round 188 losing cell [0,0] at +${i * 16} ms of the handover`,
      ).toBeLessThanOrEqual(2);
    }

    // Also verify Line 1 box (bottom row) dimmed smoothly from 1.0 to 0.55 and Line 2 box (middle row) arrived smoothly.
    // Sample all gold outline pixels in Line 1 and take the median fraction so the passing running light on individual pixels does not mask smooth dimming.
    const line1Rect = { x: 96, y: 144, width: 280, height: 48 };
    const line1Pts: { x: number; y: number; restR: number; span: number }[] =
      [];
    for (let y = line1Rect.y; y < line1Rect.y + line1Rect.height; y++) {
      for (let x = line1Rect.x; x < line1Rect.x + line1Rect.width; x++) {
        const [r, g, b] = pixelAt(beforeLine2, x, y);
        const restR = pixelAt(restRaw, x, y)[0];
        const span = r - restR;
        if (r > 200 && g > 175 && r - b > 35 && span > 80) {
          line1Pts.push({ x, y, restR, span });
        }
      }
    }
    expect(line1Pts.length).toBeGreaterThan(10);
    const line1Fracs = frames.map((f) => {
      const vals = line1Pts
        .map((p) => (pixelAt(f, p.x, p.y)[0] - p.restR) / p.span)
        .sort((a, b) => a - b);
      return vals[Math.floor(vals.length / 2)]!;
    });
    for (let i = 1; i < line1Fracs.length; i++) {
      expect(
        Math.abs(line1Fracs[i]! - line1Fracs[i - 1]!),
        `line 1 dim jump at frame ${i}`,
      ).toBeLessThanOrEqual(0.25);
    }
    expect(line1Fracs[line1Fracs.length - 1]!).toBeLessThan(0.95);
    expect(line1Fracs[line1Fracs.length - 1]!).toBeGreaterThan(0.35);

    const lastFrame = frames[frames.length - 1]!;
    const line2Pt = findGoldPixel(
      lastFrame,
      {
        x: 96,
        y: 96,
        width: 280,
        height: 48,
      },
      beforeLine2,
    );
    const line2StartR = pixelAt(beforeLine2, line2Pt.x, line2Pt.y)[0];
    const line2FullR = pixelAt(lastFrame, line2Pt.x, line2Pt.y)[0];
    const line2Span = line2FullR - line2StartR;
    expect(line2Span).toBeGreaterThan(80);
    const line2Fracs = frames.map(
      (f) => (pixelAt(f, line2Pt.x, line2Pt.y)[0] - line2StartR) / line2Span,
    );
    let sawMidLine2 = false;
    for (let i = 1; i < line2Fracs.length; i++) {
      const step = line2Fracs[i]! - line2Fracs[i - 1]!;
      expect(
        step,
        `line 2 box arrival fell at frame ${i} (${line2Fracs[i - 1]!.toFixed(2)} -> ${line2Fracs[i]!.toFixed(2)})`,
      ).toBeGreaterThanOrEqual(-0.03);
      if (line2Fracs[i]! > 0.1 && line2Fracs[i]! < 0.85) sawMidLine2 = true;
    }
    expect(sawMidLine2, "line 2 box eased through arrival").toBe(true);

    await page.keyboard.press("Space");
    await page.clock.runFor(32);
    await expect(up).toBeEnabled();
    assertAllSettled(srv, 1);
  });

  test("boxes and dark sheet leave smoothly over 700 ms after a big win", async ({
    page,
  }) => {
    const srv = await startGameServer(s6Folder, "big");
    const url = await clientUrl(s6Folder, "s6");
    const up = await openGame(page, url, figureView, { listenSpeakers: true });
    const bgPoint = { x: 16, y: 48 };
    const reelsRect = { x: 96, y: 48, width: 280, height: 144 };
    const restRaw = await grabRaw(page);
    const restBg = pixelAt(restRaw, bgPoint.x, bgPoint.y);
    const lineWinCount = async () =>
      (await soundsInOrder(page)).filter((id) => id === "line-win").length;

    await holdTime(page);
    await startVerifiedSpin(page, srv);
    await page.clock.runFor(2000);
    for (let i = 0; i < 55 && (await lineWinCount()) === 0; i++) {
      await page.clock.runFor(16);
    }
    // Advance to just before big win ends (2700 ms): box and sheet are still full.
    // Sample 48 ms apart so only stationary gold box pixels (not moving particles) are tracked.
    await page.clock.runFor(2608);
    const stableGold = await grabRaw(page);
    await page.clock.runFor(48);
    const beforeLeave = await grabRaw(page);
    // Measure each winning box on its own (grouped per reel column across reelsRect)
    // so an orbiting running light passing one pixel does not cause a false step, while
    // any single box vanishing abruptly (e.g. at 352 ms) still fails.
    const colWidth = reelsRect.width / 5;
    const boxes = Array.from({ length: 5 }, () => ({
      pts: [] as { x: number; y: number; restR: number }[],
      fullExcess: 0,
      prevFrac: 1,
      sawMid: false,
    }));
    const maxY = Math.min(
      beforeLeave.info.height,
      reelsRect.y + reelsRect.height,
    );
    const maxX = Math.min(
      beforeLeave.info.width,
      reelsRect.x + reelsRect.width,
    );
    for (let y = reelsRect.y; y < maxY; y++) {
      for (let x = reelsRect.x; x < maxX; x++) {
        const [r, g, b] = pixelAt(beforeLeave, x, y);
        const [pr, pg, pb] = pixelAt(stableGold, x, y);
        const restR = pixelAt(restRaw, x, y)[0];
        if (
          r > 175 &&
          g > 150 &&
          r - b > 30 &&
          r - restR > 60 &&
          pr > 175 &&
          pg > 150 &&
          pr - pb > 30 &&
          pr - restR > 60
        ) {
          const col = Math.min(4, Math.floor((x - reelsRect.x) / colWidth));
          const box = boxes[col]!;
          box.pts.push({ x, y, restR });
          box.fullExcess += r - restR;
        }
      }
    }
    const activeBoxes = boxes.filter((b) => b.pts.length >= 20);
    expect(activeBoxes.length, "all five winning boxes found").toBe(5);
    for (const [idx, box] of activeBoxes.entries()) {
      expect(
        box.fullExcess / box.pts.length,
        `box ${idx} gold excess`,
      ).toBeGreaterThan(60);
    }

    // Advance until round completes (up enabled) and leaving begins.
    for (let i = 0; i < 8 && !(await up.isEnabled()); i++) {
      await page.clock.runFor(16);
    }
    await expect(up).toBeEnabled();

    // Check every 16 ms across the whole 700 ms leaving curve, reading every box
    // and background from one picture per step so no single-frame flash or dropped box can hide.
    let prevBg = pixelAt(beforeLeave, bgPoint.x, bgPoint.y);
    for (let t = 0; t <= 720; t += 16) {
      const frame = await grabRaw(page);
      for (const [idx, box] of activeBoxes.entries()) {
        let curExcess = 0;
        for (const pt of box.pts) {
          curExcess += pixelAt(frame, pt.x, pt.y)[0] - pt.restR;
        }
        const curFrac = curExcess / box.fullExcess;
        const drop = box.prevFrac - curFrac;
        expect(
          drop,
          `box ${idx} leaving rose at ${t} ms (${box.prevFrac.toFixed(2)} -> ${curFrac.toFixed(2)})`,
        ).toBeGreaterThanOrEqual(-0.03);
        expect(
          Math.abs(drop),
          `box ${idx} leaving jump at ${t} ms (${box.prevFrac.toFixed(2)} -> ${curFrac.toFixed(2)})`,
        ).toBeLessThanOrEqual(0.14);
        if (curFrac > 0.15 && curFrac < 0.7) box.sawMid = true;
        box.prevFrac = curFrac;
      }
      const curBg = pixelAt(frame, bgPoint.x, bgPoint.y);
      const bgJump = Math.max(
        Math.abs(curBg[0] - prevBg[0]),
        Math.abs(curBg[1] - prevBg[1]),
        Math.abs(curBg[2] - prevBg[2]),
      );
      expect(bgJump, `sheet leaving jump at ${t} ms`).toBeLessThanOrEqual(8);
      prevBg = curBg;
      if (t < 720) await page.clock.runFor(16);
    }
    for (const [idx, box] of activeBoxes.entries()) {
      expect(box.sawMid, `box ${idx} eased smoothly while leaving`).toBe(true);
      expect(
        Math.abs(box.prevFrac),
        `box ${idx} fully gone after 700 ms`,
      ).toBeLessThan(0.05);
    }
    expect(
      Math.abs(prevBg[2] - restBg[2]),
      "sheet fully gone after 700 ms",
    ).toBeLessThanOrEqual(3);
    assertAllSettled(srv, 1);
  });

  test("skip and turn during a big win settle with exact paid amount", async ({
    page,
  }) => {
    const srv = await startGameServer(s6Folder, "big,big,small");
    const url = await clientUrl(s6Folder, "s6");
    const up = await openGame(page, url, compact);
    const restRaw = await grabRaw(page);
    const restBg = pixelAt(restRaw, 27, 80);
    const restShirt = pixelAt(restRaw, 641, 245);
    await drawLess(page);

    // Spin 1: skip during big win (€8.00).
    await holdTime(page);
    await startVerifiedSpin(page, srv);
    await page.clock.runFor(spinEndMs + 400);
    await page.keyboard.press("Space");
    await page.clock.runFor(100);
    await expect(up).toBeEnabled();
    const afterSkipAmount = await assertCleanSettledCompact(
      page,
      restBg,
      restShirt,
      "after skip",
    );

    // Spin 2: turn during big win, finish naturally (including 700 ms leaving), return to compact -> reference €8.00 readout.
    await startVerifiedSpin(page, srv);
    await page.clock.runFor(spinEndMs + 400);
    await page.setViewportSize({ width: 480, height: 800 });
    await page.clock.runFor(3000);
    await expect(up).toBeEnabled();
    await page.clock.runFor(800);
    await page.setViewportSize(compact);
    await page.clock.runFor(100);
    const naturalBigAmount = cropRect(await grabRaw(page), compactWinRect);
    expect(
      afterSkipAmount.equals(naturalBigAmount),
      "skip readout matches naturally settled big win amount",
    ).toBe(true);

    // Spin 3: small win (€1.00) must differ from the €8.00 readout.
    await startVerifiedSpin(page, srv);
    await page.clock.runFor(spinEndMs + 400);
    await page.keyboard.press("Space");
    await page.clock.runFor(100);
    await expect(up).toBeEnabled();
    const smallAmount = cropRect(await grabRaw(page), compactWinRect);
    expect(
      afterSkipAmount.equals(smallAmount),
      "big win readout differs from small win amount",
    ).toBe(false);

    const closed = assertAllSettled(srv, 3);
    expect(closed.map((r) => r.total)).toEqual([
      "8000000",
      "8000000",
      "2000000",
    ]);
  });

  test("reload during a big win settles cleanly with resting screen and exact paid amount", async ({
    page,
  }) => {
    const srv = await startGameServer(s6Folder, "big,big,small,big,big");
    const url = await clientUrl(s6Folder, "s6");
    const up = await openGame(page, url, compact);
    const restRaw = await grabRaw(page);
    const restBg = pixelAt(restRaw, 27, 80);
    const restShirt = pixelAt(restRaw, 641, 245);
    await drawLess(page);

    // Spin 1: reload during big win (€8.00) with normal motion -> settles at big-win scale (1.24).
    await holdTime(page);
    await startVerifiedSpin(page, srv);
    await page.clock.runFor(spinEndMs + 400);
    const reloaded = session(page);
    await page.clock.resume();
    await page.reload();
    await reloaded;
    await expect(up).toBeEnabled();
    const afterReloadAmount = await assertCleanSettledCompact(
      page,
      restBg,
      restShirt,
      "after reload",
    );

    // Spin 2: play big win naturally without reduced motion past 700 ms leaving and wait until still.
    await holdTime(page);
    await startVerifiedSpin(page, srv);
    await page.clock.runFor(spinEndMs + 3200);
    await expect(up).toBeEnabled();
    await page.clock.runFor(800);
    const naturalBigAmount = cropRect(await grabRaw(page), compactWinRect);
    await page.clock.runFor(100);
    expect(
      naturalBigAmount.equals(cropRect(await grabRaw(page), compactWinRect)),
      "natural big win picture stands still",
    ).toBe(true);
    expect(
      afterReloadAmount.equals(naturalBigAmount),
      "reload readout matches naturally settled big win amount",
    ).toBe(true);

    // Spin 3: small win (€1.00) must differ from the €8.00 readout.
    await startVerifiedSpin(page, srv);
    await page.clock.runFor(spinEndMs + 400);
    await page.keyboard.press("Space");
    await page.clock.runFor(100);
    await expect(up).toBeEnabled();
    const smallAmount = cropRect(await grabRaw(page), compactWinRect);
    expect(
      afterReloadAmount.equals(smallAmount),
      "reloaded big win readout differs from small win amount",
    ).toBe(false);

    // Spins 4 & 5: with reduced motion set before opening the page, reload and natural big win both match at scale 1.0.
    await page.clock.resume();
    await page.emulateMedia({ reducedMotion: "reduce" });
    const reopened = session(page);
    await page.goto(url);
    await reopened;
    await expect(up).toBeEnabled();
    await holdTime(page);
    await startVerifiedSpin(page, srv);
    await page.clock.runFor(spinEndMs + 400);
    const reloadedReduced = session(page);
    await page.clock.resume();
    await page.reload();
    await reloadedReduced;
    await expect(up).toBeEnabled();
    const afterReloadReduced = await assertCleanSettledCompact(
      page,
      restBg,
      restShirt,
      "after reload (reduced motion)",
    );
    await holdTime(page);
    await startVerifiedSpin(page, srv);
    await page.clock.runFor(spinEndMs + 3200);
    await expect(up).toBeEnabled();
    await page.clock.runFor(800);
    const naturalReduced = cropRect(await grabRaw(page), compactWinRect);
    expect(
      afterReloadReduced.equals(naturalReduced),
      "reduced-motion reload readout matches naturally settled reduced-motion big win (scale 1.0)",
    ).toBe(true);
    expect(
      afterReloadReduced.equals(afterReloadAmount),
      "reduced-motion reload (scale 1.0) differs from normal-motion reload (scale 1.24)",
    ).toBe(false);

    const closed = assertAllSettled(srv, 5);
    expect(closed.map((r) => r.total)).toEqual([
      "8000000",
      "8000000",
      "2000000",
      "8000000",
      "8000000",
    ]);
  });

  test("reduced motion keeps sheet and pose steady while only amount changes", async ({
    page,
  }) => {
    const srv = await startGameServer(s6Folder, "big,big,big");
    const url = await clientUrl(s6Folder, "s6");
    const up = await openGame(page, url, compact, { reducedMotion: true });
    await drawLess(page);

    await holdTime(page);
    await startVerifiedSpin(page, srv);
    await page.clock.runFor(spinEndMs + 1150);
    const a = await page.locator("canvas").screenshot();
    await page.clock.runFor(200);
    const b = await page.locator("canvas").screenshot();
    // Only the win readout area changes between the two frames.
    const diff = await compare(page, a, b, {
      x: 466,
      y: 366,
      width: 267,
      height: 84,
    });
    expect(diff.different).toBe(0);
    await page.keyboard.press("Space");
    await page.clock.runFor(32);
    await expect(up).toBeEnabled();
    const reducedRaw = await grabRaw(page);
    const reducedAmount = cropRect(reducedRaw, compactWinRect);
    const reducedWhite = countWhiteIn(reducedRaw, compactWinRect);

    // Changing prefers-reduced-motion takes effect immediately on the very next spin started at once.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await startVerifiedSpin(page, srv);
    await page.clock.runFor(spinEndMs + 400);
    await page.keyboard.press("Space");
    await page.clock.runFor(32);
    await expect(up).toBeEnabled();
    const normalRaw = await grabRaw(page);
    const normalAmount = cropRect(normalRaw, compactWinRect);
    expect(
      countWhiteIn(normalRaw, compactWinRect),
      "spin started immediately after leaving reduced motion grows the amount",
    ).toBeGreaterThan(reducedWhite + 100);
    expect(
      normalAmount.equals(reducedAmount),
      "normal-motion spin differs from reduced-motion amount",
    ).toBe(false);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await startVerifiedSpin(page, srv);
    await page.clock.runFor(spinEndMs + 400);
    await page.keyboard.press("Space");
    await page.clock.runFor(32);
    await expect(up).toBeEnabled();
    const reducedAgain = cropRect(await grabRaw(page), compactWinRect);
    expect(
      reducedAgain.equals(reducedAmount),
      "spin started immediately after enabling reduced motion stays at scale 1.0",
    ).toBe(true);

    assertAllSettled(srv, 3);
  });

  test("figure stays steady in every 16 ms frame of a loss until 500 ms after the end", async ({
    page,
  }) => {
    const srv = await startGameServer(s6Folder, "loss");
    const url = await clientUrl(s6Folder, "s6");
    const up = await openGame(page, url, figureView);
    // Shirt center at 480x270 (proportional to 962,368 at 1200x675).
    const restShirt = await samplePixel(page, figureShirt.x, figureShirt.y);
    expect(restShirt[0]).toBeGreaterThan(200);
    expect(restShirt[2]).toBeLessThan(110);

    await holdTime(page);
    await startVerifiedSpin(page, srv);
    // Complete check: every 16 ms frame from first frame to 500 ms after the end.
    for (let t = 0; t <= spinEndMs + 500; t += 16) {
      const [r, g, b] = await samplePixel(page, figureShirt.x, figureShirt.y);
      expect([r, g, b], `loss frame at ${t} ms flashed`).toEqual(restShirt);
      await page.clock.runFor(16);
    }
    await expect(up).toBeEnabled();
    assertAllSettled(srv, 1);
  });

  test("figure jumps, switches picture, keeps shadow on ground, and eases back on a win", async ({
    page,
  }) => {
    const srv = await startGameServer(s6Folder, "medium");
    const url = await clientUrl(s6Folder, "s6");
    const up = await openGame(page, url, figureView);
    await page.addScriptTag({
      type: "module",
      content: 'import { game } from "/src/index.ts"; window.__plGame = game;',
    });
    await page.waitForFunction(() => "__plGame" in window);

    const boundsOf = (element: string) =>
      page.evaluate((el) => {
        const pts = window.__plGame?.corners({
          scene: "pocket-table",
          element: el,
        });
        if (!pts?.length) return undefined;
        const xs = pts.map((p) => p.x);
        const ys = pts.map((p) => p.y);
        return {
          minX: Math.min(...xs),
          maxX: Math.max(...xs),
          minY: Math.min(...ys),
          maxY: Math.max(...ys),
        };
      }, element);

    const restFigure = await boundsOf("piece-gardener");
    const restShadow = await boundsOf("shadow-piece-gardener");
    expect(restFigure).toBeDefined();
    expect(restShadow).toBeDefined();
    const restRaw = await grabRaw(page);
    const restShirt = await samplePixel(page, figureShirt.x, figureShirt.y);

    await holdTime(page);
    await startVerifiedSpin(page, srv);
    // Advance until `win-medium` is actually in flight near jump peak, verifying clip time, picture, and height first.
    await page.clock.runFor(spinEndMs + 300);
    let peakState = await page.evaluate(() =>
      window.__plGame?.motionState?.("pocket-table"),
    );
    for (let i = 0; i < 30; i++) {
      const clip = peakState?.clips.find((c) => c.clip === "win-medium");
      if (
        clip &&
        clip.elapsed >= 250 &&
        peakState?.pictures["piece-gardener"] === "piece-gardener-cheer-1" &&
        (peakState?.rigTopY["piece-gardener"] ?? 0) < -20
      ) {
        break;
      }
      await page.clock.runFor(16);
      peakState = await page.evaluate(() =>
        window.__plGame?.motionState?.("pocket-table"),
      );
    }
    const peakClip = peakState?.clips.find((c) => c.clip === "win-medium");
    expect(
      peakClip,
      "win-medium clip must be active at jump peak",
    ).toBeDefined();
    expect(
      peakClip!.elapsed,
      "win-medium clip must be in flight (past wind-up, before landing)",
    ).toBeGreaterThanOrEqual(250);
    expect(peakClip!.elapsed).toBeLessThan(760);
    expect(
      peakState?.pictures["piece-gardener"],
      "cheering picture must be showing at jump peak",
    ).toBe("piece-gardener-cheer-1");
    expect(
      peakState?.rigTopY["piece-gardener"],
      "figure mesh must actually be lifted upward at jump peak",
    ).toBeLessThan(-20);

    const peakRaw = await grabRaw(page);
    const aboveHead = {
      x: Math.max(0, Math.floor(restFigure!.minX)),
      y: Math.max(0, Math.floor(restFigure!.minY) - 22),
      width: Math.max(10, Math.ceil(restFigure!.maxX - restFigure!.minX)),
      height: 18,
    };
    expect(
      countPixelDiff(
        cropRect(restRaw, aboveHead),
        cropRect(peakRaw, aboveHead),
      ),
      "figure lifts upward above its resting head at jump peak",
    ).toBeGreaterThan(20);

    const shadowCenterX = Math.round((restShadow!.minX + restShadow!.maxX) / 2);
    const shadowGroundY = Math.round(
      restShadow!.minY + (restShadow!.maxY - restShadow!.minY) * 0.5,
    );
    const [sr, sg, sb] = await samplePixel(page, shadowCenterX, shadowGroundY);
    const [lr, lg, lb] = await samplePixel(
      page,
      Math.max(2, Math.floor(restShadow!.minX) - 6),
      shadowGroundY,
    );
    const [rr, rg, rb] = await samplePixel(
      page,
      Math.min(figureView.width - 2, Math.ceil(restShadow!.maxX) + 6),
      shadowGroundY,
    );
    const shadowSum = sr + sg + sb;
    expect(
      Math.min(lr + lg + lb, rr + rg + rb) - shadowSum,
      "shadow stays visibly darker than both sides of the floor while figure is in the air",
    ).toBeGreaterThanOrEqual(18);

    // Sample the figure shirt shifted upward during the jump so we verify no see-through gap.
    const [r, g, b] = await samplePixel(
      page,
      figureShirt.x,
      figureShirt.y - 16,
    );
    expect(r, "figure stays opaque at jump peak").toBeGreaterThan(140);
    expect(b, "figure shirt color stays warm at jump peak").toBeLessThan(130);
    expect(Math.abs(g - restShirt[1])).toBeLessThan(70);

    // Finish win-medium (2200 ms) + wayBack (360 ms) and particles (3100 ms), then check figure returns to rest.
    await page.clock.runFor(3100);
    await expect(up).toBeEnabled();
    const endState = await page.evaluate(() =>
      window.__plGame?.motionState?.("pocket-table"),
    );
    expect(endState?.pictures["piece-gardener"]).toBe("piece-gardener-1");
    expect(endState?.clips ?? []).toEqual([]);
    const endRaw = await grabRaw(page);
    expect(
      countPixelDiff(cropRect(restRaw, aboveHead), cropRect(endRaw, aboveHead)),
      "figure eases back down to resting position",
    ).toBe(0);
    assertAllSettled(srv, 1);
  });

  test("skip during pose change and next spin during way-back restore resting figure", async ({
    page,
  }) => {
    const srv = await startGameServer(s6Folder, "small,small,small");
    const url = await clientUrl(s6Folder, "s6");
    const up = await openGame(page, url, figureView);
    const restShirt = await samplePixel(page, figureShirt.x, figureShirt.y);

    await holdTime(page);
    // Spin 1: skip during small squash / picture change restores resting figure.
    await startVerifiedSpin(page, srv);
    await page.clock.runFor(spinEndMs + 240);
    await page.keyboard.press("Space");
    await page.clock.runFor(32);
    await expect(up).toBeEnabled();
    expect(await samplePixel(page, figureShirt.x, figureShirt.y)).toEqual(
      restShirt,
    );

    // Spins 2 & 3: spin started 50 ms into way-back restores resting figure immediately.
    await startVerifiedSpin(page, srv);
    await page.clock.runFor(spinEndMs + 1350);
    await startVerifiedSpin(page, srv);
    await page.clock.runFor(100);
    const afterSpin = await samplePixel(page, figureShirt.x, figureShirt.y);
    expect(Math.abs(afterSpin[0] - restShirt[0])).toBeLessThanOrEqual(4);
    expect(Math.abs(afterSpin[1] - restShirt[1])).toBeLessThanOrEqual(4);
    expect(Math.abs(afterSpin[2] - restShirt[2])).toBeLessThanOrEqual(4);
    await page.keyboard.press("Space");
    await page.clock.runFor(32);
    await expect(up).toBeEnabled();
    assertAllSettled(srv, 3);
  });

  test("natural end of every win size and special win returns figure to breathing first picture and keeps cheering pose off in following loss and quiet round", async ({
    page,
  }) => {
    const rounds = "medium,loss,small,line-win,big,loss,feature,line-win";
    const srv = await startGameServer(s6Folder, rounds);
    const url = await clientUrl(s6Folder, "s6");
    const up = await openGame(page, url, figureView);
    await page.addScriptTag({
      type: "module",
      content: 'import { game } from "/src/index.ts"; window.__plGame = game;',
    });
    await page.waitForFunction(() => "__plGame" in window);

    const figureArea: Rect = { x: 350, y: 80, width: 80, height: 110 };
    const restRaw = await grabRaw(page);
    const restCrop = cropRect(restRaw, figureArea);
    const breatheDiff = (a: Buffer, b: Buffer) => {
      let count = 0;
      for (let i = 0; i < a.length; i += 3) {
        if (
          Math.abs(a[i]! - b[i]!) > 2 ||
          Math.abs(a[i + 1]! - b[i + 1]!) > 2 ||
          Math.abs(a[i + 2]! - b[i + 2]!) > 2
        ) {
          count += 1;
        }
      }
      return count;
    };

    await holdTime(page);
    let cheerCrop: Buffer | undefined;
    let specialSignRect: Rect | undefined;
    const winSizes = [
      ["medium", "loss"],
      ["small", "quiet"],
      ["big", "loss"],
      ["feature", "quiet"],
    ] as const;
    for (const [size, followKind] of winSizes) {
      await startVerifiedSpin(page, srv);
      if (!cheerCrop) {
        let winStarted = false;
        for (let waited = 0; waited < spinEndMs + 500; waited += 32) {
          const started = await page.evaluate(() =>
            Boolean(
              window.__plGame
                ?.motionState?.("pocket-table")
                ?.clips.some((c) => c.clip === "win-medium"),
            ),
          );
          if (started) {
            winStarted = true;
            break;
          }
          await page.clock.runFor(32);
        }
        expect(winStarted, "medium win clip started after spin").toBe(true);
        await page.clock.runFor(500);
        cheerCrop = cropRect(await grabRaw(page), figureArea);
      } else if (size === "feature") {
        // Verify Sample Six's real special-win round activates the second look and visibly draws its sign.
        // feature.json lands "top" on reels 0 and 2, so reels 3 and 4 run tension before landing.
        const maxFeatureLookMs = spinEndMs + 4500;
        for (let waited = 0; waited < maxFeatureLookMs; waited += 50) {
          const look = await page.evaluate(() =>
            window.__plGame?.stage.read("look", { scene: "pocket-table" }),
          );
          if (look === "second") break;
          await page.clock.runFor(50);
        }
        await page.clock.runFor(300);
        const specialState = await page.evaluate(() => ({
          look: window.__plGame?.stage.read("look", { scene: "pocket-table" }),
          texts: window.__plGame?.texts() ?? [],
          corners: window.__plGame?.corners({
            scene: "pocket-table",
            element: "special-win",
          }),
        }));
        expect(
          specialState.look,
          "special win switches scene to second look",
        ).toBe("second");
        expect(
          specialState.texts.some((t) => /special win/i.test(t)),
          `special win shows Special win sign text (saw ${JSON.stringify(specialState.texts)})`,
        ).toBe(true);
        const pts = specialState.corners ?? [];
        expect(pts.length, "special-win sign has screen corners").toBe(4);
        const xs = pts.map((p) => p.x);
        const ys = pts.map((p) => p.y);
        const x = Math.max(0, Math.floor(Math.min(...xs)));
        const y = Math.max(0, Math.floor(Math.min(...ys)));
        specialSignRect = {
          x,
          y,
          width: Math.min(figureView.width - x, Math.ceil(Math.max(...xs)) - x),
          height: Math.min(
            figureView.height - y,
            Math.ceil(Math.max(...ys)) - y,
          ),
        };
        const duringRaw = await grabRaw(page);
        expect(
          countPixelDiff(
            cropRect(duringRaw, specialSignRect),
            cropRect(restRaw, specialSignRect),
          ),
          "special win sign is visibly drawn on screen",
        ).toBeGreaterThan(100);
      }
      const cheer = cheerCrop;
      const maxWinEnd = size === "feature" ? 7000 : spinEndMs + 6500;
      for (
        let waited = 0;
        waited < maxWinEnd && !(await up.isEnabled());
        waited += 50
      ) {
        await page.clock.runFor(50);
      }
      await expect(up, `${size} win ended naturally`).toBeEnabled();

      // Wait until way-back (360 ms) and special-win look/sign way-out (600 ms) finish, then 1.5 s more to confirm breathing of first picture.
      await page.clock.runFor(size === "feature" ? 700 : 400);
      if (size === "feature" && specialSignRect) {
        const afterLook = await page.evaluate(() =>
          window.__plGame?.stage.read("look", { scene: "pocket-table" }),
        );
        expect(afterLook, "special win returns to normal look").toBeNull();
        const afterRaw = await grabRaw(page);
        expect(
          countPixelDiff(
            cropRect(afterRaw, specialSignRect),
            cropRect(restRaw, specialSignRect),
          ),
          "special win sign clears completely after round end",
        ).toBe(0);
      }
      const stateAfterWayBack = await page.evaluate(() =>
        window.__plGame?.motionState?.("pocket-table"),
      );
      expect(
        stateAfterWayBack?.pictures["piece-gardener"],
        `${size} shows resting picture in player after way-back`,
      ).toBe("piece-gardener-1");
      for (let waited = 0; waited < 3500; waited += 50) {
        const liveParticles = await page.evaluate(
          () => window.__plGame?.motionState?.("pocket-table")?.particles ?? 0,
        );
        if (liveParticles === 0) break;
        await page.clock.runFor(50);
      }
      const afterWayBack = cropRect(await grabRaw(page), figureArea);
      await page.clock.runFor(700);
      const midBreathe = cropRect(await grabRaw(page), figureArea);
      await page.clock.runFor(800);
      const afterBreathe = cropRect(await grabRaw(page), figureArea);
      const stateAfterBreathe = await page.evaluate(() =>
        window.__plGame?.motionState?.("pocket-table"),
      );
      expect(
        stateAfterBreathe?.pictures["piece-gardener"],
        `${size} stays on resting picture 1.5s after way-back`,
      ).toBe("piece-gardener-1");

      for (const [label, sample] of [
        ["after way-back", afterWayBack],
        ["after 1.5s breathe", afterBreathe],
      ] as const) {
        const diffToRest = countPixelDiff(sample, restCrop);
        const diffToCheer = countPixelDiff(sample, cheer);
        expect(
          diffToRest,
          `${size} ${label} shows resting picture rather than cheering`,
        ).toBeLessThan(diffToCheer);
        expect(
          diffToCheer,
          `${size} ${label} does not match cheering picture`,
        ).toBeGreaterThan(200);
      }
      expect(
        Math.max(
          breatheDiff(afterWayBack, midBreathe),
          breatheDiff(midBreathe, afterBreathe),
        ),
        `${size} figure actively breathes after natural win end`,
      ).toBeGreaterThan(15);

      // Immediately start a losing or quiet (1x bet) spin and verify no frame at 0, 200, 400, 1000 ms shows cheering pose.
      await startVerifiedSpin(page, srv);
      let elapsed = 0;
      for (const t of [0, 200, 400, 1000]) {
        if (t > elapsed) {
          await page.clock.runFor(t - elapsed);
          elapsed = t;
        }
        const followState = await page.evaluate(() =>
          window.__plGame?.motionState?.("pocket-table"),
        );
        expect(
          followState?.pictures["piece-gardener"],
          `${followKind} after ${size} at ${t}ms keeps resting picture in player`,
        ).toBe("piece-gardener-1");
        const lossSample = cropRect(await grabRaw(page), figureArea);
        const diffToRest = countPixelDiff(lossSample, restCrop);
        const diffToCheer = countPixelDiff(lossSample, cheer);
        expect(
          diffToRest,
          `${followKind} after ${size} at ${t}ms shows resting picture rather than cheering`,
        ).toBeLessThan(diffToCheer);
        expect(
          diffToCheer,
          `${followKind} after ${size} at ${t}ms never shows cheering picture`,
        ).toBeGreaterThan(200);
      }
      const maxFollowWait =
        (followKind === "quiet" ? spinEndMs + 1000 : spinEndMs + 400) - elapsed;
      for (
        let waited = 0;
        waited < maxFollowWait && !(await up.isEnabled());
        waited += 50
      ) {
        await page.clock.runFor(50);
      }
      await expect(up, `${followKind} after ${size} ended`).toBeEnabled();
    }
    assertAllSettled(srv, 8);
  });

  test("stopParticles lets natural win particles fall on, fades them within 300 ms on new spin, cuts them on skip, and emits none after round end", async ({
    page,
  }) => {
    const srv = await startGameServer(s6Folder, "big,loss,big");
    const url = await clientUrl(s6Folder, "s6");
    const up = await openGame(page, url, figureView);
    await page.addScriptTag({
      type: "module",
      content: 'import { game } from "/src/index.ts"; window.__plGame = game;',
    });
    await page.waitForFunction(() => "__plGame" in window);

    // Strips outside the spinning reels, gardener, and bottom HUD where particles fall from top to bottom.
    const topStrip: Rect = { x: 200, y: 8, width: 220, height: 34 };
    const leftStrip: Rect = { x: 4, y: 12, width: 74, height: 185 };
    const restRaw = await grabRaw(page);
    const restTop = cropRect(restRaw, topStrip);
    const restLeft = cropRect(restRaw, leftStrip);
    const particleDiff = (raw: RawImage) =>
      countPixelDiff(cropRect(raw, topStrip), restTop) +
      countPixelDiff(cropRect(raw, leftStrip), restLeft);
    const sumRgbDiff = (a: Buffer, b: Buffer) => {
      let total = 0;
      for (let i = 0; i < a.length; i += 3) {
        const dr = Math.abs(a[i]! - b[i]!);
        const dg = Math.abs(a[i + 1]! - b[i + 1]!);
        const db = Math.abs(a[i + 2]! - b[i + 2]!);
        if (dr > 2 || dg > 2 || db > 2) total += dr + dg + db;
      }
      return total;
    };
    const particleEnergy = (raw: RawImage) =>
      sumRgbDiff(cropRect(raw, topStrip), restTop) +
      sumRgbDiff(cropRect(raw, leftStrip), restLeft);

    await holdTime(page);
    // 1. Natural big win ends at ~2700 ms without waiting for particles; particles keep falling and none are born after end.
    await startVerifiedSpin(page, srv);
    const maxBigWinEnd = spinEndMs + 3200;
    let bigElapsed = 0;
    for (
      ;
      bigElapsed < maxBigWinEnd && !(await up.isEnabled());
      bigElapsed += 32
    ) {
      await page.clock.runFor(32);
    }
    expect(
      bigElapsed,
      "big win ran through spin and presentation before ending",
    ).toBeGreaterThan(2700);
    await expect(
      up,
      "big win ended naturally without waiting for particles",
    ).toBeEnabled();
    const countAtEnd =
      (await page.evaluate(
        () => window.__plGame?.motionState?.("pocket-table")?.particles ?? 0,
      )) ?? 0;
    expect(
      countAtEnd,
      "particles are still in the air at natural big win end",
    ).toBeGreaterThan(0);
    await page.clock.runFor(32);
    const countAfterEnd =
      (await page.evaluate(
        () => window.__plGame?.motionState?.("pocket-table")?.particles ?? 0,
      )) ?? 0;
    expect(
      countAfterEnd,
      "no new particles are born after natural round end",
    ).toBeLessThanOrEqual(countAtEnd);
    const naturalEndRaw = await grabRaw(page);
    const atNaturalEnd = particleDiff(naturalEndRaw);
    const energyAtStart = particleEnergy(naturalEndRaw);
    expect(
      atNaturalEnd,
      "particles continue falling after natural big win end",
    ).toBeGreaterThan(30);

    // 2. Starting a new spin fades remaining particles out over 300 ms: still visible at
    //    100 ms and 200 ms, strictly weaker each time, and completely gone by 320 ms.
    await startVerifiedSpin(page, srv);
    await page.clock.runFor(100);
    const rawAt100 = await grabRaw(page);
    const diffAt100 = particleDiff(rawAt100);
    const energyAt100 = particleEnergy(rawAt100);
    const countAt100 =
      (await page.evaluate(
        () => window.__plGame?.motionState?.("pocket-table")?.particles ?? 0,
      )) ?? 0;
    expect(
      countAt100,
      "particles still live 100 ms after spin start",
    ).toBeGreaterThan(0);
    expect(
      diffAt100,
      "particles still drawn 100 ms after spin start",
    ).toBeGreaterThan(0);
    expect(
      energyAt100,
      "particles are weaker 100 ms after spin start than at spin start",
    ).toBeLessThan(energyAtStart);

    await page.clock.runFor(100);
    const rawAt200 = await grabRaw(page);
    const diffAt200 = particleDiff(rawAt200);
    const energyAt200 = particleEnergy(rawAt200);
    const countAt200 =
      (await page.evaluate(
        () => window.__plGame?.motionState?.("pocket-table")?.particles ?? 0,
      )) ?? 0;
    expect(
      countAt200,
      "particles still live 200 ms after spin start",
    ).toBeGreaterThan(0);
    expect(
      diffAt200,
      "particles still drawn 200 ms after spin start",
    ).toBeGreaterThan(0);
    expect(
      energyAt200,
      "particles are weaker 200 ms after spin start than at 100 ms",
    ).toBeLessThan(energyAt100);

    await page.clock.runFor(120);
    const diffAt320 = particleDiff(await grabRaw(page));
    expect(diffAt320, "particles are gone within 320 ms of spin start").toBe(0);
    const left = await page.evaluate(
      () => window.__plGame?.motionState?.("pocket-table")?.particles ?? -1,
    );
    expect(left, "zero live particles after 300 ms fade").toBe(0);

    const maxLossWait = spinEndMs + 400 - 320;
    for (
      let waited = 0;
      waited < maxLossWait && !(await up.isEnabled());
      waited += 50
    ) {
      await page.clock.runFor(50);
    }
    await expect(up).toBeEnabled();

    // 3. Skipping mid-win cuts particles immediately at once.
    await startVerifiedSpin(page, srv);
    let particlesStarted = false;
    for (let waited = 0; waited < spinEndMs + 1000; waited += 32) {
      const active = await page.evaluate(() =>
        Boolean(
          window.__plGame
            ?.motionState?.("pocket-table")
            ?.clips.some((c) => c.clip === "particles-big"),
        ),
      );
      if (active) {
        particlesStarted = true;
        break;
      }
      await page.clock.runFor(32);
    }
    expect(particlesStarted, "big win particles started before skip").toBe(
      true,
    );
    await page.clock.runFor(900);
    expect(
      countPixelDiff(cropRect(await grabRaw(page), topStrip), restTop),
      "particles are falling before skip",
    ).toBeGreaterThan(30);
    await page.keyboard.press("Space");
    await page.clock.runFor(32);
    await expect(up).toBeEnabled();
    expect(
      countPixelDiff(cropRect(await grabRaw(page), topStrip), restTop),
      "skip ends particles at once",
    ).toBe(0);
    const leftAfterSkip = await page.evaluate(
      () => window.__plGame?.motionState?.("pocket-table")?.particles ?? -1,
    );
    expect(leftAfterSkip, "zero live particles after skip").toBe(0);
    assertAllSettled(srv, 3);
  });

  test("Sample Six amount grows from small to medium to big in portrait inside its plate", async ({
    browser,
  }) => {
    const srv = await startGameServer(s6Folder, "small,medium,big");
    const url = await clientUrl(s6Folder, "s6");
    const viewport = { width: 390, height: 844 };
    // Measure at 2x density so narrow 1-2% width differences on wide Linux fonts do not tie
    // to the same integer CSS pixel at the plate width limit, and sample each tier in its
    // settled hold (after count-up beat ends) so beat phase never masks big > medium.
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    try {
      const up = await openGame(page, url, viewport);
      await drawLess(page);
      await holdTime(page);

      const clip = {
        x: Math.round(0.7 * viewport.width),
        y: Math.round(0.7 * viewport.height),
        width: Math.round(0.29 * viewport.width),
        height: Math.round(0.2 * viewport.height),
      };
      const restRaw = await grabRaw(page, clip);
      const plate = detectPlate(restRaw, 160);

      const measure = async (settledAfterSpinMs: number) => {
        await startVerifiedSpin(page, srv);
        await page.clock.runFor(spinEndMs + settledAfterSpinMs);
        const peakRaw = await grabRaw(page, clip);
        const box = measureAmountBox(restRaw, peakRaw, plate, 150);
        expect(box.maxY).toBeGreaterThan(box.minY);
        expect(box.minX, "amount left inside plate").toBeGreaterThanOrEqual(
          plate.plateLeft,
        );
        expect(box.maxX, "amount right inside plate").toBeLessThanOrEqual(
          plate.plateRight,
        );
        expect(box.minY, "amount top below label").toBeGreaterThan(
          plate.labelMaxY,
        );
        expect(box.maxY, "amount bottom inside plate").toBeLessThanOrEqual(
          plate.plateBottom,
        );
        await page.keyboard.press("Space");
        await page.clock.runFor(50);
        await expect(up).toBeEnabled();
        return { w: box.maxX - box.minX, h: box.maxY - box.minY };
      };

      const small = await measure(1050);
      const med = await measure(1800);
      const big = await measure(2200);
      expect(med.h).toBeGreaterThan(small.h);
      expect(med.w).toBeGreaterThan(small.w);
      expect(big.w).toBeGreaterThan(med.w);
      expect(big.h).toBeGreaterThanOrEqual(med.h);
      assertAllSettled(srv, 3);
    } finally {
      await context.close();
    }
  });

  test("Sample Six highest win at raised bet stays inside its plate at smallest windows", async ({
    page,
  }) => {
    const srv = await startGameServer(s6Folder, "highest,highest");
    const url = await clientUrl(s6Folder, "s6");
    const up = await openGame(page, url, { width: 640, height: 360 });
    const down = page.getByRole("button", { name: "Lower the bet" });
    await drawLess(page);
    await holdTime(page);

    for (let i = 0; i < 3; i++) {
      await up.dispatchEvent("click");
      await page.clock.runFor(50);
    }
    await expect(down).toBeEnabled();

    for (const viewport of [
      { width: 640, height: 360 },
      { width: 360, height: 640 },
    ]) {
      await page.setViewportSize(viewport);
      await page.clock.runFor(50);
      const isLandscape = viewport.width > viewport.height;
      const clip = {
        x: Math.round((isLandscape ? 0.56 : 0.7) * viewport.width),
        y: Math.round((isLandscape ? 0.8 : 0.7) * viewport.height),
        width: Math.round((isLandscape ? 0.2 : 0.29) * viewport.width),
        height: Math.round((isLandscape ? 0.19 : 0.2) * viewport.height),
      };
      const restRaw = await grabRaw(page, clip);
      const plate = detectPlate(restRaw, 160);
      await startVerifiedSpin(page, srv);
      await page.clock.runFor(2000);
      for (let i = 0; i < 120 && (await down.isEnabled()) === false; i++) {
        const currentRaw = await grabRaw(page, clip);
        const boxNow = measureAmountBox(restRaw, currentRaw, plate, 150);
        if (boxNow.maxY > boxNow.minY) break;
        await page.clock.runFor(50);
      }
      await page.clock.runFor(400);
      const peakRaw = await grabRaw(page, clip);
      const box = measureAmountBox(restRaw, peakRaw, plate, 150);
      expect(box.maxY).toBeGreaterThan(box.minY);
      expect(box.minX, "amount left inside plate").toBeGreaterThanOrEqual(
        plate.plateLeft,
      );
      expect(box.maxX, "amount right inside plate").toBeLessThanOrEqual(
        plate.plateRight,
      );
      expect(box.minY, "amount top below label").toBeGreaterThan(
        plate.labelMaxY,
      );
      expect(box.maxY, "amount bottom inside plate").toBeLessThanOrEqual(
        plate.plateBottom,
      );
      await page.keyboard.press("Space");
      await page.clock.runFor(50);
      await expect(down).toBeEnabled();
    }
    const closed = assertAllSettled(srv, 2);
    expect(BigInt(closed[0]!.bet)).toBeGreaterThan(100n);
    expect(BigInt(closed[1]!.bet)).toBeGreaterThan(100n);
  });

  test.describe("Arabic AED at 3x pixel density", () => {
    test.use({ deviceScaleFactor: 3 });

    for (const viewport of [
      { width: 390, height: 844 },
      { width: 360, height: 640 },
    ]) {
      test(`Sample Six Arabic AED big win stays inside its plate at beat peak at ${viewport.width}x${viewport.height}`, async ({
        page,
      }) => {
        const srv = await startGameServer(s6ArFolder, "r265");
        const url = await clientUrl(s6ArFolder, "s6-ar");
        await page.route("**/api/session", async (route) => {
          const res = await route.fetch();
          const body = (await res.json()) as Record<string, unknown>;
          await route.fulfill({
            response: res,
            json: { ...body, currency: "AED", language: "ar" },
          });
        });
        const up = await openGame(page, url, viewport, {
          listenSpeakers: true,
        });
        const tickCount = async () =>
          (await soundsInOrder(page)).filter((id) => id === "count-up-tick")
            .length;
        await holdTime(page);

        const clip = {
          x: Math.round(0.7 * viewport.width),
          y: Math.round(0.7 * viewport.height),
          width: Math.round(0.29 * viewport.width),
          height: Math.round(0.22 * viewport.height),
        };
        const restRaw = await grabRaw(page, clip);
        const plate = detectPlate(restRaw, 150);

        // 175 ms steps render ~13 3x frames across spin + boxes and land on exact 350 ms beat peak (2 * 175 ms).
        await drawEvery(page, 175);
        await startVerifiedSpin(page, srv);
        await page.clock.runFor(3300);
        for (let i = 0; i < 6 && (await tickCount()) === 0; i++) {
          await page.clock.runFor(175);
        }
        expect(await tickCount(), "count-up started").toBeGreaterThan(0);
        // Advance to exact beat peak: 350 ms into countTo (sin(350/280*2pi) = 1.0, growShare = 1).
        await page.clock.runFor(350);
        const peakRaw = await grabRaw(page, clip);
        const box = measureAmountBox(restRaw, peakRaw, plate, 110, 36);
        expect(box.maxY).toBeGreaterThan(0);
        expect(
          box.maxY,
          `Arabic AED at ${viewport.width}x${viewport.height} @3x bottom ${box.maxY} vs plateBottom ${plate.plateBottom}`,
        ).toBeLessThanOrEqual(plate.plateBottom);
        expect(box.minX).toBeGreaterThanOrEqual(plate.plateLeft);
        expect(box.maxX).toBeLessThanOrEqual(plate.plateRight);
        await page.keyboard.press("Space");
        await page.clock.runFor(175);
        await expect(up).toBeEnabled();
        assertAllSettled(srv, 1);
      });
    }
  });

  test("Pocket Lines medium amount grows larger than small in portrait", async ({
    page,
  }) => {
    const srv = await startGameServer(plFolder, "small,medium");
    const url = await clientUrl(plFolder, "pl");
    const up = await openGame(page, url, { width: 390, height: 844 });
    await drawLess(page);
    await holdTime(page);

    const measurePl = async () => {
      // In Pocket Lines portrait at 390x844, win-value sits around x: 117..273, y: 398..440.
      const clip = { x: 100, y: 390, width: 190, height: 60 };
      await startVerifiedSpin(page, srv);
      await page.clock.runFor(spinEndMs + 1000);
      const { data, info } = await grabRaw(page, clip);
      let minY = info.height;
      let maxY = 0;
      let minX = info.width;
      let maxX = 0;
      for (let y = 0; y < info.height; y++) {
        for (let x = 0; x < info.width; x++) {
          const i = (y * info.width + x) * info.channels;
          if (data[i]! > 150 && data[i + 1]! > 150 && data[i + 2]! > 150) {
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
          }
        }
      }
      expect(maxY).toBeGreaterThan(minY);
      await page.keyboard.press("Space");
      await page.clock.runFor(50);
      await expect(up).toBeEnabled();
      return { w: maxX - minX, h: maxY - minY };
    };

    const plSmall = await measurePl();
    const plMed = await measurePl();
    expect(plMed.h).toBeGreaterThan(plSmall.h);
    expect(plMed.w).toBeGreaterThan(plSmall.w);
    assertAllSettled(srv, 2);
  });

  test("Sample Six default bet 100 keeps small, medium, and big win sizes and lengths", async ({
    page,
  }) => {
    const srv = await startGameServer(s6Folder, "small,medium,big");
    const url = await clientUrl(s6Folder, "s6");
    const up = await openGame(page, url, figureView, { listenSpeakers: true });
    const down = page.getByRole("button", { name: "Lower the bet" });
    await expect(down).toBeDisabled();

    const bgPoint = { x: 16, y: 48 };
    const restRaw = await grabRaw(page);
    const restBg = pixelAt(restRaw, bgPoint.x, bgPoint.y);
    const lineWinCount = async () =>
      (await soundsInOrder(page)).filter((id) => id === "line-win").length;

    await holdTime(page);
    for (const [roundName, expectedMs, expectedSheet, steps] of [
      ["small", 1300, 0, 2],
      ["medium", 2200, 0.22, 2],
      ["big", 2700, 0.46, 2],
    ] as const) {
      const beforeLines = await lineWinCount();
      await startVerifiedSpin(page, srv);
      await page.clock.runFor(2000);
      for (let i = 0; i < 55 && (await lineWinCount()) === beforeLines; i++) {
        await page.clock.runFor(16);
      }
      expect(
        await lineWinCount(),
        `default-bet ${roundName} line-win`,
      ).toBeGreaterThan(beforeLines);
      const winStart = await page.evaluate(() => Date.now());
      await expect(up).toBeDisabled();

      await page.clock.runFor(368);
      const bg = pixelAt(await grabRaw(page), bgPoint.x, bgPoint.y);
      const expectedBlue = Math.round(restBg[2] * (1 - expectedSheet));
      expect(
        Math.abs(bg[2] - expectedBlue),
        `default-bet ${roundName} sheet blue ${bg[2]} vs ${expectedBlue}`,
      ).toBeLessThanOrEqual(6);

      const elapsed = (await page.evaluate(() => Date.now())) - winStart;
      await page.clock.runFor(expectedMs - elapsed - 16);
      await expect(up).toBeDisabled();
      let finishedAt = -1;
      for (let i = 0; i < steps + 4; i++) {
        await page.clock.runFor(16);
        if (await up.isEnabled()) {
          finishedAt = (await page.evaluate(() => Date.now())) - winStart;
          break;
        }
      }
      expect(
        finishedAt,
        `default-bet ${roundName} finished`,
      ).toBeGreaterThanOrEqual(expectedMs);
      expect(
        finishedAt,
        `default-bet ${roundName} frame budget`,
      ).toBeLessThanOrEqual(expectedMs + steps * 16);
    }
    const closed = assertAllSettled(srv, 3);
    expect(closed.map((r) => r.bet)).toEqual(["100", "100", "100"]);
  });

  test("Pocket Lines win lengths match 1.3 s, 2.2 s, and 2.8 s without waiting on the flourish", async ({
    page,
  }) => {
    const srv = await startGameServer(plFolder, "small,medium,multi2");
    const url = await clientUrl(plFolder, "pl");
    const up = await openGame(page, url, figureView, { listenSpeakers: true });
    const lineWinCount = async () =>
      (await soundsInOrder(page)).filter((id) => id === "line-win").length;

    await holdTime(page);
    for (const [roundName, expectedMs, steps] of [
      ["small", 1300, 2],
      ["medium", 2200, 2],
      ["multi2", 2800, 3],
    ] as const) {
      const beforeLines = await lineWinCount();
      await startVerifiedSpin(page, srv);
      await page.clock.runFor(2000);
      for (let i = 0; i < 55 && (await lineWinCount()) === beforeLines; i++) {
        await page.clock.runFor(16);
      }
      expect(
        await lineWinCount(),
        `pocket-lines ${roundName} line-win`,
      ).toBeGreaterThan(beforeLines);
      const winStart = await page.evaluate(() => Date.now());
      await expect(up).toBeDisabled();

      await page.clock.runFor(expectedMs - 16);
      await expect(up).toBeDisabled();
      let finishedAt = -1;
      for (let i = 0; i < steps + 4; i++) {
        await page.clock.runFor(16);
        if (await up.isEnabled()) {
          finishedAt = (await page.evaluate(() => Date.now())) - winStart;
          break;
        }
      }
      expect(
        finishedAt,
        `pocket-lines ${roundName} finished`,
      ).toBeGreaterThanOrEqual(expectedMs);
      expect(
        finishedAt,
        `pocket-lines ${roundName} frame budget`,
      ).toBeLessThanOrEqual(expectedMs + steps * 16);
    }
    assertAllSettled(srv, 3);
  });

  async function measurePocketLinesFlourish(
    page: Page,
    pressTimes: readonly number[],
    options: { readonly checkStars48?: boolean; readonly checkSkip?: boolean },
  ) {
    const rounds = [
      "small",
      ...pressTimes.flatMap(() => ["small", "loss"]),
      ...(options.checkSkip ? ["medium"] : []),
    ];
    const srv = await startGameServer(plFolder, rounds.join(","));
    const url = await clientUrl(plFolder, "pl");
    if (options.checkStars48) {
      await page.route(/\/src\/open-game\.ts(?:\?|$)/, async (route) => {
        const response = await route.fetch();
        const source = await response.text();
        const marker = "const graph = mustPass(";
        expect(source).toContain(marker);
        const hook = `
const __origStageCall = stage.running.call.bind(stage.running);
const __sparklePlays = (window.__sparklePlays = []);
let __sparkleId = 1;
stage.running.call = (action, data) => {
  const res = __origStageCall(action, data);
  if ((action === "playSceneClip" || action === "playClip") && data && data.clip === "win-sparkle") {
    const rec = { id: __sparkleId++, startedAt: Date.now(), endedAt: undefined };
    __sparklePlays.push(rec);
    Promise.resolve(res).finally(() => { rec.endedAt = Date.now(); });
  }
  return res;
};
`;
        await route.fulfill({
          response,
          body: source.replace(marker, hook + marker),
        });
      });
    }
    const up = await openGame(page, url, figureView, { listenSpeakers: true });
    // Pocket Lines landscape (1600x900 scaled 0.3 to 480x270): safeArea (80,45) + hud (0,713) +
    // spin-button (1250,0) = (1330,758) -> (399, 227.4), opaque circle radius 18.3 px.
    const spinClip: Rect = { x: 375, y: 202, width: 48, height: 50 };
    const countSounds = async (id: string) =>
      (await soundsInOrder(page)).filter((s) => s === id).length;

    // Warmth-weighted vertical centroid of the coral Spin button face; invariant to uniform
    // opacity changes (such as the disabled look while waiting for the server).
    const spinFaceY = (img: RawImage): number => {
      let sumY = 0;
      let weight = 0;
      const ch = img.info.channels;
      for (let y = 0; y < img.info.height; y++) {
        for (let x = 0; x < img.info.width; x++) {
          const i = (y * img.info.width + x) * ch;
          const warmth = img.data[i]! - img.data[i + 2]!;
          if (warmth > 25) {
            sumY += y * warmth;
            weight += warmth;
          }
        }
      }
      expect(weight, "Spin button face visible").toBeGreaterThan(400);
      return sumY / weight;
    };

    const runSmallToFree = async () => {
      const beforeLines = await countSounds("line-win");
      await startVerifiedSpin(page, srv);
      await page.clock.runFor(2000);
      for (
        let i = 0;
        i < 55 && (await countSounds("line-win")) === beforeLines;
        i++
      ) {
        await page.clock.runFor(16);
      }
      const winStart = await page.evaluate(() => Date.now());
      await page.clock.runFor(1300);
      for (let i = 0; i < 8 && !(await up.isEnabled()); i++) {
        await page.clock.runFor(16);
      }
      await expect(up).toBeEnabled();
      return winStart;
    };

    await holdTime(page);
    const restSpin = await grabRaw(page, spinClip);

    // 1. Undisturbed nod: measure max 16 ms step across its fastest reversal (128..288 ms),
    //    confirm chime once and return to rest at 624 ms.
    await runSmallToFree();
    const clicksAtFree = await countSounds("button-click");
    const y0 = spinFaceY(await grabRaw(page, spinClip));
    let minY = y0;
    let maxY = y0;
    let idleMaxStep = 0;
    await page.clock.runFor(128);
    let prevY = spinFaceY(await grabRaw(page, spinClip));
    minY = Math.min(minY, prevY);
    maxY = Math.max(maxY, prevY);
    for (let t = 144; t <= 288; t += 16) {
      await page.clock.runFor(16);
      const y = spinFaceY(await grabRaw(page, spinClip));
      idleMaxStep = Math.max(idleMaxStep, Math.abs(y - prevY));
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      prevY = y;
    }
    await page.clock.runFor(624 - 288);
    const lastIdleFrame = await grabRaw(page, spinClip);
    expect(maxY - minY, "nod visibly moves Spin button").toBeGreaterThan(0.9);
    expect(idleMaxStep, "undisturbed nod has finite step").toBeGreaterThan(0);
    expect(
      (await countSounds("button-click")) - clicksAtFree,
      "chime sounds once when idle",
    ).toBe(1);
    expect(
      countDiffPixels(restSpin, lastIdleFrame, 6),
      "Spin button returns to rest after nod",
    ).toBe(0);

    // 2. Press at each requested offset: check the first ten 16 ms frames after the press
    //    and then every third frame until the nod's end, ending at rest with no late chime.
    for (const pressAt of pressTimes) {
      type SparklePlay = {
        id: number;
        startedAt: number;
        endedAt: number | undefined;
      };
      const readSparkles = () =>
        page.evaluate(
          () => (Reflect.get(window, "__sparklePlays") ?? []) as SparklePlay[],
        );

      await runSmallToFree();
      const clicksAtWinFree = await countSounds("button-click");
      if (pressAt > 16) await page.clock.runFor(pressAt - 16);
      let yBefore = spinFaceY(await grabRaw(page, spinClip));
      await page.clock.runFor(16);
      const runningBeforePress =
        options.checkStars48 && pressAt === 48
          ? (await readSparkles()).filter((p) => p.endedAt === undefined)
          : [];
      const totalBeforePress =
        options.checkStars48 && pressAt === 48
          ? (await readSparkles()).length
          : 0;
      if (options.checkStars48 && pressAt === 48) {
        expect(runningBeforePress.length).toBeGreaterThan(0);
      }
      const clicksBeforePress = await countSounds("button-click");
      await startVerifiedSpin(page, srv);
      await expect(up).toBeDisabled();

      if (options.checkStars48 && pressAt === 48) {
        const afterPress = await readSparkles();
        expect(afterPress.length, "no new win-sparkle at press").toBe(
          totalBeforePress,
        );
        for (const prev of runningBeforePress) {
          const same = afterPress.find((p) => p.id === prev.id);
          expect(
            same?.endedAt,
            `win-sparkle #${prev.id} keeps running across press`,
          ).toBeUndefined();
        }
      }

      let lastFrame = await grabRaw(page, spinClip);
      let curY = spinFaceY(lastFrame);
      expect(
        Math.abs(curY - yBefore),
        `press at ${pressAt} ms: jump right on press (${yBefore.toFixed(2)} -> ${curY.toFixed(2)}, max ${idleMaxStep.toFixed(2)})`,
      ).toBeLessThanOrEqual(idleMaxStep + 0.05);
      yBefore = curY;

      let t = pressAt;
      for (let frame = 1; frame <= 10 && t + 16 <= 624; frame++) {
        t += 16;
        await page.clock.runFor(16);
        lastFrame = await grabRaw(page, spinClip);
        curY = spinFaceY(lastFrame);
        expect(
          Math.abs(curY - yBefore),
          `press at ${pressAt} ms: jump at ${t} ms (${yBefore.toFixed(2)} -> ${curY.toFixed(2)}, max ${idleMaxStep.toFixed(2)})`,
        ).toBeLessThanOrEqual(idleMaxStep + 0.05);
        yBefore = curY;
      }
      while (t < 624) {
        const dt = Math.min(48, 624 - t);
        const frames = Math.ceil(dt / 16);
        t += dt;
        await page.clock.runFor(dt);
        lastFrame = await grabRaw(page, spinClip);
        curY = spinFaceY(lastFrame);
        expect(
          Math.abs(curY - yBefore),
          `press at ${pressAt} ms: jump at ${t} ms (${yBefore.toFixed(2)} -> ${curY.toFixed(2)}, max ${(frames * idleMaxStep).toFixed(2)})`,
        ).toBeLessThanOrEqual(frames * idleMaxStep + 0.05);
        yBefore = curY;
      }
      expect(
        countDiffPixels(restSpin, lastFrame, 6),
        `press at ${pressAt} ms: Spin button at rest by nod end`,
      ).toBe(0);

      const spinElapsed = 624 - pressAt;
      const maxRemaining = Math.max(0, spinEndMs + 400 - spinElapsed);
      for (
        let waited = 0;
        waited < maxRemaining && !(await up.isEnabled());
        waited += 50
      ) {
        await page.clock.runFor(50);
      }
      await expect(up).toBeEnabled();
      expect(
        (await countSounds("button-click")) - clicksBeforePress,
        `press at ${pressAt} ms: no late chime after press`,
      ).toBe(0);
      expect(
        (await countSounds("button-click")) - clicksAtWinFree,
        `press at ${pressAt} ms: total chimes since free`,
      ).toBe(pressAt < 180 ? 0 : 1);

      if (options.checkStars48 && pressAt === 48) {
        const allSparkles = await readSparkles();
        expect(
          allSparkles.length,
          "no new win-sparkle started during next spin",
        ).toBe(totalBeforePress);
        for (const p of runningBeforePress) {
          const done = allSparkles.find((x) => x.id === p.id);
          expect(done?.endedAt, `win-sparkle #${p.id} ended`).toBeDefined();
          expect(
            Math.abs(done!.endedAt! - done!.startedAt - 1000),
            `win-sparkle #${p.id} ended at start + 1000 ms within one frame`,
          ).toBeLessThanOrEqual(16);
        }
      }
    }

    if (options.checkSkip) {
      const clicksBeforeSkip = await countSounds("button-click");
      await startVerifiedSpin(page, srv);
      await page.clock.runFor(spinEndMs + 800);
      await expect(up).toBeDisabled();
      await page.keyboard.press("Space");
      await expect(up).toBeEnabled();
      await page.clock.runFor(800);
      expect(
        (await countSounds("button-click")) - clicksBeforeSkip,
        "no late chime after skip during count",
      ).toBe(0);
    }

    const closed = assertAllSettled(srv, rounds.length);
    for (let i = 0; i < pressTimes.length; i++) {
      expect(closed[2 + i * 2]!.total).toBe("0");
    }
  }

  test("Pocket Lines flourish nod finishes when idle, runs smoothly through a 48 ms press with stars gone by 1 s, and settles on skip", async ({
    page,
  }) => {
    await measurePocketLinesFlourish(page, [48], {
      checkStars48: true,
      checkSkip: true,
    });
  });

  test("Pocket Lines flourish nod runs smoothly through presses at 128 and 288 ms without late chimes", async ({
    page,
  }) => {
    await measurePocketLinesFlourish(page, [128, 288], {});
  });

  test("Pocket Lines reduced motion stills symbols, stars, and flourish nod while keeping clip end times and chime", async ({
    page,
  }) => {
    const url = await clientUrl(plFolder, "pl");
    // Pocket Lines landscape (1600x900 scaled 0.3 to 480x270):
    // reel opening (400,130,800,480) -> (120,39,240,144); col 0 -> (120,39,48,144);
    // spin-button center = (80+1250, 45+713)*0.3 = (399, 227.4), opaque circle radius 18.3 px.
    const reelsClip: Rect = { x: 120, y: 39, width: 240, height: 144 };
    const col0Clip: Rect = { x: 120, y: 39, width: 48, height: 144 };

    const measureMotion = async (
      reducedMotion: boolean,
      firstOpen: boolean,
    ) => {
      const srv = await startGameServer(plFolder, "multi2");
      if (!firstOpen) await page.clock.resume();
      await page.emulateMedia({
        reducedMotion: reducedMotion ? "reduce" : "no-preference",
      });
      const up = await openGame(page, url, figureView, {
        listenSpeakers: firstOpen,
        reducedMotion,
      });
      if (firstOpen) await drawLess(page);
      await page.addScriptTag({
        type: "module",
        content:
          'import { game } from "/src/index.ts"; window.__plGame = game;',
      });
      await page.waitForFunction(() => "__plGame" in window);
      await page.evaluate(() => {
        const g = window.__plGame;
        if (!g) throw new Error("Pocket Lines game handle missing");
        const ends: { clip: string; at: number }[] = [];
        window.__plEnds = ends;
        window.__plStart = 0;
        g.stage.listen((event, data) => {
          if (event === "clipEnded") {
            const clip = data["clip"];
            ends.push({
              clip: typeof clip === "string" ? clip : "",
              at: Date.now() - (window.__plStart ?? 0),
            });
          }
        });
      });

      // Inscribed 22x22 square strictly inside spin-1's opaque circle (center 399,227.4, r=18.3)
      // so no transparent margin pixel touches the fading dark sheet behind the button.
      const spinClip: Rect = { x: 388, y: 216, width: 22, height: 22 };
      const countSounds = async (id: string) =>
        (await soundsInOrder(page)).filter((s) => s === id).length;

      await holdTime(page);
      await page.evaluate(() => {
        window.__plStart = Date.now();
      });
      const stopsBefore = await countSounds("reel-stop");
      await startVerifiedSpin(page, srv);
      // Advance until reel 0 lands and its `land` symbol clip starts (300 ms).
      await page.clock.runFor(1150);
      for (
        let i = 0;
        i < 20 && (await countSounds("reel-stop")) === stopsBefore;
        i++
      ) {
        await page.clock.runFor(50);
      }
      expect(await countSounds("reel-stop")).toBeGreaterThan(stopsBefore);
      // Advance 150 ms past landing so the 120 ms blur fade has finished while the
      // 300 ms `land` clip is still mid-flight on column 0.
      await page.clock.runFor(150);
      const playingLand = await page.evaluate(() => {
        const playing = window.__plGame?.stage.read("playing");
        return Array.isArray(playing)
          ? (
              playing as readonly {
                clip?: string;
                position?: { column?: number };
              }[]
            ).filter((p) => p.clip === "land" && p.position?.column === 0)
              .length
          : 0;
      });
      expect(
        playingLand,
        "land clip must be active on reel 0 during landing",
      ).toBe(3);
      const landA = await grabRaw(page, col0Clip);
      await page.clock.runFor(100);
      const landB = await grabRaw(page, col0Clip);
      const landDiff = countDiffPixels(landA, landB, 0);

      // Advance until line-win starts. All wins show together from then, and their `cherry-win`
      // clips peak at +360 ms. At +500 ms the boxes have arrived and the symbols are still
      // swollen. Compare +200 ms later.
      for (let i = 0; i < 60 && (await countSounds("line-win")) === 0; i++) {
        await page.clock.runFor(50);
      }
      expect(await countSounds("line-win")).toBeGreaterThan(0);
      await page.clock.runFor(500);
      const reelsA = await grabRaw(page, reelsClip);
      await page.clock.runFor(200);
      const reelsB = await grabRaw(page, reelsClip);
      const reelsDiff = countDiffPixels(reelsA, reelsB, 0);

      // Advance until count finishes (2800 ms) and win-flourish starts while count stands still.
      await page.clock.runFor(2160);
      for (let i = 0; i < 8 && !(await up.isEnabled()); i++) {
        await page.clock.runFor(50);
      }
      const clicksBeforeFlourish = await countSounds("button-click");
      // Compare two Spin button pictures 200 ms apart during win-flourish (+100 ms and +300 ms).
      await page.clock.runFor(100);
      const spinA = await grabRaw(page, spinClip);
      await page.clock.runFor(200);
      const spinB = await grabRaw(page, spinClip);
      const spinDiff = countDiffPixels(spinA, spinB, 0);

      await page.clock.runFor(500);
      const chimes = (await countSounds("button-click")) - clicksBeforeFlourish;
      const ends = await page.evaluate(() => window.__plEnds ?? []);
      assertAllSettled(srv, 1);
      return {
        landA,
        landB,
        landDiff,
        reelsA,
        reelsDiff,
        spinDiff,
        chimes,
        ends,
      };
    };

    const measureNoLandClip = async () => {
      const noLandRoot = await mkdtemp(join(tmpdir(), "mechanaria-noland-"));
      try {
        const noLandFolder = await copyGame(noLandRoot, "pocket-lines");
        const gamePath = join(noLandFolder, "game.json");
        const doc = JSON.parse(await readFile(gamePath, "utf8")) as {
          frontend: {
            orchestrations: {
              landSymbols: {
                do: { with: Record<string, unknown> }[];
              };
            };
          };
        };
        doc.frontend.orchestrations.landSymbols.do[0]!.with["strength"] = {
          value: 0,
        };
        await writeFile(gamePath, JSON.stringify(doc, null, 2));
        const multi2 = await readFile(
          join(plFolder, "math/rounds/multi2.json"),
        );
        await mkdir(join(noLandFolder, "math/rounds"), { recursive: true });
        await writeFile(join(noLandFolder, "math/rounds/multi2.json"), multi2);

        const srv = await startGameServer(noLandFolder, "multi2");
        const noLandUrl = await clientUrl(noLandFolder, "pl-noland");
        await page.clock.resume();
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await openGame(page, noLandUrl, figureView, {
          listenSpeakers: false,
          reducedMotion: false,
        });
        const countSounds = async (id: string) =>
          (await soundsInOrder(page)).filter((s) => s === id).length;
        await holdTime(page);
        const stopsBefore = await countSounds("reel-stop");
        await startVerifiedSpin(page, srv);
        await page.clock.runFor(1150);
        for (
          let i = 0;
          i < 20 && (await countSounds("reel-stop")) === stopsBefore;
          i++
        ) {
          await page.clock.runFor(50);
        }
        expect(await countSounds("reel-stop")).toBeGreaterThan(stopsBefore);
        await page.clock.runFor(150);
        const landA = await grabRaw(page, col0Clip);
        await page.clock.runFor(100);
        const landB = await grabRaw(page, col0Clip);
        await page.keyboard.press("Space");
        await page.clock.runFor(100);
        assertAllSettled(srv, 1);
        return { landA, landB };
      } finally {
        await rm(noLandRoot, { recursive: true, force: true });
      }
    };

    const reduced = await measureMotion(true, true);
    expect(
      reduced.landDiff,
      "Pocket Lines landed symbols stay completely still with reduced motion",
    ).toBe(0);
    expect(
      reduced.reelsDiff,
      "Pocket Lines winning symbols and stars stay completely still with reduced motion",
    ).toBe(0);
    expect(
      reduced.spinDiff,
      "Pocket Lines Spin button stays completely still with reduced motion",
    ).toBe(0);
    expect(
      reduced.chimes,
      "flourish chime still sounds with reduced motion",
    ).toBe(1);

    const normal = await measureMotion(false, false);
    const noLand = await measureNoLandClip();
    const landClipOnlyDiff = Math.max(
      countDiffPixels(normal.landA, noLand.landA, 0),
      countDiffPixels(normal.landB, noLand.landB, 0),
    );
    // Compare normal vs reduced at the exact same +500 ms frame (`cherry-win` near its peak of scale 1.38, dy -28).
    // Yellow/orange `win-sparkle` stars (#FFF6D0..#FF9900, R/G <= 1.67) over dark teal can never
    // produce deep crimson cherry pixels (R > 130, R > 2.2 * G, B < 80), isolating symbol `win` from stars.
    let winSymbolNewRed = 0;
    let winStarNewOrange = 0;
    const isCherryRed = (r: number, g: number, b: number) =>
      r > 130 && r > g * 2.2 && b < 80;
    const isStarOrange = (r: number, g: number, b: number) =>
      r > 230 && g >= 140 && g <= 220 && b < 110;
    for (
      let i = 0;
      i < normal.reelsA.data.length;
      i += normal.reelsA.info.channels
    ) {
      const wasRed = isCherryRed(
        reduced.reelsA.data[i]!,
        reduced.reelsA.data[i + 1]!,
        reduced.reelsA.data[i + 2]!,
      );
      const nowRed = isCherryRed(
        normal.reelsA.data[i]!,
        normal.reelsA.data[i + 1]!,
        normal.reelsA.data[i + 2]!,
      );
      if (!wasRed && nowRed) winSymbolNewRed++;
      const wasStar = isStarOrange(
        reduced.reelsA.data[i]!,
        reduced.reelsA.data[i + 1]!,
        reduced.reelsA.data[i + 2]!,
      );
      const nowStar = isStarOrange(
        normal.reelsA.data[i]!,
        normal.reelsA.data[i + 1]!,
        normal.reelsA.data[i + 2]!,
      );
      if (!wasStar && nowStar) winStarNewOrange++;
    }
    expect(
      normal.landDiff,
      "Pocket Lines landed symbols bounce without reduced motion",
    ).toBeGreaterThan(20);
    expect(
      landClipOnlyDiff,
      "Pocket Lines land clip itself visibly moves symbols beyond the reel spring",
    ).toBeGreaterThan(20);
    expect(
      winSymbolNewRed,
      "Pocket Lines winning symbols swell without reduced motion (independent of stars)",
    ).toBeGreaterThan(50);
    expect(
      winStarNewOrange,
      "Pocket Lines win-sparkle stars appear without reduced motion",
    ).toBeGreaterThan(15);
    expect(
      normal.reelsDiff,
      "Pocket Lines winning symbols and stars animate without reduced motion",
    ).toBeGreaterThan(20);
    expect(
      normal.spinDiff,
      "Pocket Lines Spin button nods without reduced motion",
    ).toBeGreaterThan(10);
    expect(
      reduced.ends.map((e) => e.clip),
      "symbol land, win, win-sparkle, and win-flourish clips all finish",
    ).toEqual(
      expect.arrayContaining(["land", "win", "win-sparkle", "win-flourish"]),
    );
    expect(
      reduced.ends.map((e) => e.clip),
      "every clip ends in the same order with reduced motion as without",
    ).toEqual(normal.ends.map((e) => e.clip));
    for (let i = 0; i < reduced.ends.length; i++) {
      const clip = reduced.ends[i]!.clip;
      const shift = normal.ends[i]!.at - reduced.ends[i]!.at;
      // `land` starts at the hard stop in both modes, and the clips after the spin when the
      // reels are at rest, which is as late with less movement, where the knock is smaller.
      expect(
        Math.abs(shift),
        `${clip} clip #${i} end shift`,
      ).toBeLessThanOrEqual(50);
    }
  });

  for (const [label, toggleAt] of [
    ["during landing", "landing"],
    ["during win", "win"],
  ] as const) {
    test(`Pocket Lines keeps spin-start reduced motion across clips, boxes, and amount when toggled ${label}`, async ({
      page,
    }) => {
      const url = await clientUrl(plFolder, "pl");
      const portrait = { width: 390, height: 844 } as const;
      // Pocket Lines portrait (390x844): win-value around x:100..290, y:390..450;
      // compute exact reel opening and cell rects from the live scene corners.
      const amountClip: Rect = { x: 100, y: 390, width: 190, height: 60 };

      const measureAmountHeight = (
        raw: Awaited<ReturnType<typeof grabRaw>>,
      ) => {
        let minY = raw.info.height;
        let maxY = 0;
        for (let y = 0; y < raw.info.height; y++) {
          for (let x = 0; x < raw.info.width; x++) {
            const i = (y * raw.info.width + x) * raw.info.channels;
            if (
              raw.data[i]! > 150 &&
              raw.data[i + 1]! > 150 &&
              raw.data[i + 2]! > 150
            ) {
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        expect(maxY).toBeGreaterThan(minY);
        return maxY - minY;
      };

      const runCase = async (startReduced: boolean, firstOpen: boolean) => {
        const srv = await startGameServer(plFolder, "multi2");
        if (!firstOpen) await page.clock.resume();
        await page.emulateMedia({
          reducedMotion: startReduced ? "reduce" : "no-preference",
        });
        const up = await openGame(page, url, portrait, {
          listenSpeakers: firstOpen,
          reducedMotion: startReduced,
        });
        await page.addScriptTag({
          type: "module",
          content:
            'import { game } from "/src/index.ts"; window.__plGame = game;',
        });
        await page.waitForFunction(() => "__plGame" in window);
        const reelBounds = await page.evaluate(() => {
          const pts = window.__plGame?.corners({
            scene: "pocket-table",
            element: "reel-area",
          });
          if (!pts || pts.length < 4) return null;
          const xs = pts.map((p) => p.x);
          const ys = pts.map((p) => p.y);
          return {
            x: Math.floor(Math.min(...xs)),
            y: Math.floor(Math.min(...ys)),
            width: Math.ceil(Math.max(...xs) - Math.min(...xs)),
            height: Math.ceil(Math.max(...ys) - Math.min(...ys)),
          };
        });
        expect(reelBounds).not.toBeNull();
        const reelsClip: Rect = reelBounds!;
        const colW = Math.floor(reelsClip.width / 5);
        const col2Clip: Rect = {
          x: reelsClip.x + colW * 2,
          y: reelsClip.y,
          width: colW,
          height: reelsClip.height,
        };

        const countSounds = async (id: string) =>
          (await soundsInOrder(page)).filter((s) => s === id).length;

        await holdTime(page);
        const stopsBefore = await countSounds("reel-stop");
        const spinStart = await page.evaluate(() => Date.now());
        await startVerifiedSpin(page, srv);

        const advanceTo = async (targetMs: number) => {
          const now = (await page.evaluate(() => Date.now())) - spinStart;
          if (targetMs > now) await page.clock.runFor(targetMs - now);
        };

        if (toggleAt === "landing") {
          await advanceTo(576);
          await page.emulateMedia({
            reducedMotion: startReduced ? "no-preference" : "reduce",
          });
        }

        // Wait until reel 2 lands (3rd reel-stop), then advance 176 ms past landing so the
        // knock is over while the 300 ms `land` clip is still mid-flight.
        while ((await countSounds("reel-stop")) - stopsBefore < 3) {
          await page.clock.runFor(16);
        }
        await page.clock.runFor(176);
        const playingCol2Land = await page.evaluate(() => {
          const playing = window.__plGame?.stage.read("playing");
          return Array.isArray(playing)
            ? (
                playing as readonly {
                  clip?: string;
                  position?: { column?: number };
                }[]
              ).filter((p) => p.clip === "land" && p.position?.column === 2)
                .length
            : 0;
        });
        expect(
          playingCol2Land,
          `land clip must be active on column 2 after the knock (${label})`,
        ).toBe(3);
        const col2A = await grabRaw(page, col2Clip);
        await page.clock.runFor(96);
        const col2B = await grabRaw(page, col2Clip);
        const col2LandDiff = countDiffPixels(col2A, col2B, 0);

        // Wait until the win celebration starts (`line-win` after all 5 reels rest).
        while ((await countSounds("line-win")) === 0) {
          await page.clock.runFor(16);
        }
        if (toggleAt === "win") {
          await page.clock.runFor(160);
          await page.emulateMedia({
            reducedMotion: startReduced ? "no-preference" : "reduce",
          });
        }

        // 500 ms after the win starts, its boxes have arrived and the `cherry-win` clips, which
        // start with them, are still near their peak.
        await page.clock.runFor(toggleAt === "win" ? 340 : 500);
        const reelsA = await grabRaw(page, reelsClip);
        await page.clock.runFor(200);
        const reelsB = await grabRaw(page, reelsClip);
        const reelsDiff = countDiffPixels(reelsA, reelsB, 0);

        await page.clock.runFor(200);
        const amountH = measureAmountHeight(await grabRaw(page, amountClip));

        for (let i = 0; i < 60 && !(await up.isEnabled()); i++) {
          await page.clock.runFor(50);
        }
        await expect(up).toBeEnabled();
        assertAllSettled(srv, 1);
        return { col2LandDiff, reelsDiff, amountH };
      };

      const red = await runCase(true, true);
      const norm = await runCase(false, false);

      expect(
        red.col2LandDiff,
        `col 2 land still after toggle off ${label}`,
      ).toBe(0);
      expect(red.reelsDiff, `win reels still after toggle off ${label}`).toBe(
        0,
      );

      expect(
        norm.col2LandDiff,
        `col 2 land moves after toggle on ${label}`,
      ).toBeGreaterThan(20);
      expect(
        norm.reelsDiff,
        `win reels move after toggle on ${label}`,
      ).toBeGreaterThan(50);
      expect(
        norm.amountH,
        `amount grows after toggle on ${label}`,
      ).toBeGreaterThan(red.amountH);
    });
  }

  test("freePort assigns disjoint per-worker ranges and skips occupied ports", async () => {
    const base = 24_000;
    const stride = 20;
    const w0 = new Set<number>();
    const w1 = new Set<number>();
    for (let i = 0; i < 8; i++) {
      const p0 = Number(await freePort(0, { base, stride, startOffset: i }));
      const p1 = Number(await freePort(1, { base, stride, startOffset: i }));
      expect(p0).toBeGreaterThanOrEqual(base);
      expect(p0).toBeLessThan(base + stride);
      expect(p1).toBeGreaterThanOrEqual(base + stride);
      expect(p1).toBeLessThan(base + stride * 2);
      expect(p0).toBeLessThan(32_768);
      expect(p1).toBeLessThan(32_768);
      w0.add(p0);
      w1.add(p1);
    }
    for (const p of w0) expect(w1.has(p)).toBe(false);

    // Occupy the exact starting port in worker 2's range and confirm freePort skips it.
    const occupiedPort = Number(
      await freePort(2, { base, stride, startOffset: 0 }),
    );
    const blocker = createSocket().listen(occupiedPort, "127.0.0.1");
    await once(blocker, "listening");
    try {
      const skipped = Number(
        await freePort(2, {
          base,
          stride,
          startOffset: occupiedPort - (base + 2 * stride),
        }),
      );
      expect(skipped).not.toBe(occupiedPort);
      expect(skipped).toBeGreaterThanOrEqual(base + 2 * stride);
      expect(skipped).toBeLessThan(base + 3 * stride);
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });

  test("rounds of Pocket Lines and Sample Six emit no missing-position or new console warnings", async ({
    page,
  }) => {
    const warnings: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "warning" && !msg.text().startsWith("[.WebGL-")) {
        warnings.push(msg.text());
      }
    });
    for (const [folder, cacheKey, roundName] of [
      [plFolder, "pl", "medium"],
      [s6Folder, "s6", "small"],
    ] as const) {
      const url = await clientUrl(folder, cacheKey);
      await startGameServer(folder, roundName);
      await openGame(page, url, compact);
      await holdTime(page);
      await startRound(page);
      await page.clock.runFor(4500);
    }
    expect(warnings).toEqual([]);
  });

  if (process.env["CAPTURES_OUT"]) {
    test("captures three sizes and 16ms frame strips when CAPTURES_OUT is set", async ({
      page,
    }) => {
      test.setTimeout(180_000);
      const out = process.env["CAPTURES_OUT"]!;
      await mkdir(out, { recursive: true });

      const makeStrip = async (
        frames: readonly Buffer[],
        file: string,
        w = 300,
        h = 169,
      ) => {
        const resized = await Promise.all(
          frames.map((buf) => sharp(buf).resize(w, h).toBuffer()),
        );
        await sharp({
          create: {
            width: w * resized.length,
            height: h,
            channels: 4,
            background: { r: 0, g: 0, b: 0, alpha: 1 },
          },
        })
          .composite(
            resized.map((input, idx) => ({
              input,
              left: idx * w,
              top: 0,
            })),
          )
          .png()
          .toFile(join(out, file));
      };

      const s6CapRoot = join(workerTemp, "s6-cap");
      await mkdir(s6CapRoot, { recursive: true });
      const s6Cap = await copyGame(s6CapRoot, "sample-six");
      await prepareSampleSixRounds(s6Cap);

      const plBigRoot = join(workerTemp, "pl-big");
      await mkdir(plBigRoot, { recursive: true });
      const plBig = await copyGame(plBigRoot, "pocket-lines");
      await preparePocketLinesRounds(plBig);
      const plBigGamePath = join(plBig, "game.json");
      const plBigGame = JSON.parse(await readFile(plBigGamePath, "utf8")) as {
        frontend: {
          children: { winPresentation: { settings?: Record<string, number> } };
        };
      };
      plBigGame.frontend.children.winPresentation.settings = {
        ...plBigGame.frontend.children.winPresentation.settings,
        "highlight.mediumLimit": 1,
        "highlight.bigLimit": 2,
        "counter.mediumLimit": 1,
        "counter.bigLimit": 2,
      };
      await writeFile(plBigGamePath, JSON.stringify(plBigGame));

      for (const [gameName, folder, cacheKey, sizes] of [
        ["sample-six", s6Cap, "s6-cap", ["small", "medium", "big"] as const],
        ["pocket-lines", plFolder, "pl", ["small", "medium"] as const],
        ["pocket-lines-lowered-limits", plBig, "pl-big", ["medium"] as const],
      ] as const) {
        const url = await clientUrl(folder, cacheKey);
        for (const sizeName of sizes) {
          const outSize =
            gameName === "pocket-lines-lowered-limits" ? "big" : sizeName;
          for (const [layout, viewport] of [
            ["landscape", { width: 1200, height: 675 }],
            ["portrait", { width: 480, height: 800 }],
          ] as const) {
            await startGameServer(folder, sizeName);
            await openGame(page, url, viewport);
            await holdTime(page);
            await startRound(page);

            if (
              gameName === "sample-six" &&
              sizeName === "big" &&
              layout === "landscape"
            ) {
              await page.clock.runFor(spinEndMs);
              const arrival: Buffer[] = [];
              for (let i = 0; i < 8; i++) {
                await page.clock.runFor(48);
                arrival.push(await page.locator("canvas").screenshot());
              }
              await makeStrip(arrival, "strip-arrival-big-landscape.png");

              // Advance to 600 ms into win-big: capture figure-in strip.
              await page.clock.runFor(600 - 8 * 48);
              const figIn: Buffer[] = [];
              for (let i = 0; i < 8; i++) {
                figIn.push(
                  await page.screenshot({
                    clip: { x: 860, y: 210, width: 220, height: 280 },
                  }),
                );
                await page.clock.runFor(48);
              }
              await makeStrip(figIn, "strip-figure-in-landscape.png", 165, 210);

              // Still at count running (~984 ms): take main big capture.
              await page.locator("canvas").screenshot({
                path: join(out, `${gameName}-${outSize}-${layout}.png`),
              });

              // Advance to round end (2700 ms): capture leaving + figure-out strips.
              await page.clock.runFor(2700 - 600 - 8 * 48);
              const leaving: Buffer[] = [];
              const figOut: Buffer[] = [];
              for (let i = 0; i < 8; i++) {
                leaving.push(await page.locator("canvas").screenshot());
                figOut.push(
                  await page.screenshot({
                    clip: { x: 860, y: 210, width: 220, height: 280 },
                  }),
                );
                await page.clock.runFor(64);
              }
              await makeStrip(leaving, "strip-leaving-big-landscape.png");
              await makeStrip(
                figOut,
                "strip-figure-out-landscape.png",
                165,
                210,
              );
            } else {
              await page.clock.runFor(spinEndMs + 950);
              await page.locator("canvas").screenshot({
                path: join(out, `${gameName}-${outSize}-${layout}.png`),
              });
            }
          }
        }
      }

      // Second line of round 188 easing open (landscape 1200x675, 8 frames across 0..224 ms).
      await startGameServer(s6Cap, "r188");
      const s6Url = await clientUrl(s6Cap, "s6-cap");
      await openGame(
        page,
        s6Url,
        { width: 1200, height: 675 },
        { listenSpeakers: true },
      );
      const lineWins = async () =>
        (await soundsInOrder(page)).filter((id) => id === "line-win").length;
      await holdTime(page);
      await startRound(page);
      await page.clock.runFor(2000);
      for (let i = 0; i < 55 && (await lineWins()) < 1; i++) {
        await page.clock.runFor(16);
      }
      await page.clock.runFor(576);
      for (let i = 0; i < 6 && (await lineWins()) < 2; i++) {
        await page.clock.runFor(16);
      }
      const line2Frames: Buffer[] = [];
      for (let i = 0; i < 8; i++) {
        line2Frames.push(await page.locator("canvas").screenshot());
        await page.clock.runFor(32);
      }
      await makeStrip(line2Frames, "strip-round188-line2-landscape.png");

      // Big win clip in real time (landscape 1200x675).
      await startGameServer(s6Cap, "big");
      const clipContext = await page
        .context()
        .browser()!
        .newContext({
          viewport: { width: 1200, height: 675 },
          recordVideo: { dir: out, size: { width: 1200, height: 675 } },
        });
      const clipPage = await clipContext.newPage();
      await openGame(clipPage, s6Url, { width: 1200, height: 675 });
      const clipRaise = clipPage.getByRole("button", {
        name: "Raise the bet",
        exact: true,
      });
      await startRound(clipPage);
      await expect(clipRaise).toBeEnabled({ timeout: 30_000 });
      // Wait for the 700 ms soft leaving to complete and the canvas to stand completely still
      // (full amount standing, boxes and dark sheet gone, button enabled), then hold 1+ s more.
      await clipPage.waitForTimeout(1000);
      await expect
        .poll(
          async () => {
            const shotA = await clipPage.locator("canvas").screenshot();
            await clipPage.waitForTimeout(250);
            const shotB = await clipPage.locator("canvas").screenshot();
            return shotA.equals(shotB);
          },
          { timeout: 15_000, intervals: [250] },
        )
        .toBe(true);
      await expect(clipRaise).toBeEnabled();
      await clipPage.waitForTimeout(1200);
      await clipPage.locator("canvas").screenshot();
      const videoPath = await clipPage.video()?.path();
      await clipContext.close();
      if (videoPath) {
        const { rename } = await import("node:fs/promises");
        await rename(videoPath, join(out, "clip-big-win-landscape.webm"));
      }
      // Pocket Lines landing-to-rest strips (~100 ms steps) for small and big (lowered-limits) wins.
      const makeGridStrip = async (
        frames: readonly Buffer[],
        file: string,
        cols: number,
        w = 320,
        h = 180,
      ) => {
        const rows = Math.ceil(frames.length / cols);
        const resized = await Promise.all(
          frames.map((buf) => sharp(buf).resize(w, h).toBuffer()),
        );
        await sharp({
          create: {
            width: w * cols,
            height: h * rows,
            channels: 4,
            background: { r: 0, g: 0, b: 0, alpha: 1 },
          },
        })
          .composite(
            resized.map((input, idx) => ({
              input,
              left: (idx % cols) * w,
              top: Math.floor(idx / cols) * h,
            })),
          )
          .png()
          .toFile(join(out, file));
      };

      for (const [label, folder, cacheKey, roundName, totalMs] of [
        ["small", plFolder, "pl", "small", 3300],
        ["big", plBig, "pl-big", "medium", 4700],
      ] as const) {
        const plUrl = await clientUrl(folder, cacheKey);
        await startGameServer(folder, roundName);
        await openGame(page, plUrl, { width: 1200, height: 675 });
        await holdTime(page);
        await startRound(page);
        // Start right at reel 0 landing (~500 ms) and capture every 100 ms until everything rests.
        await page.clock.runFor(500);
        const frames: Buffer[] = [];
        for (let t = 500; t <= totalMs; t += 100) {
          frames.push(await page.locator("canvas").screenshot());
          if (t < totalMs) await page.clock.runFor(100);
        }
        await makeGridStrip(
          frames,
          `strip-pocket-lines-${label}-landing-to-rest.png`,
          7,
        );
      }
    });
  }

  const countPixelDiff = (a: Buffer, b: Buffer) => {
    let diff = 0;
    for (let i = 0; i < a.length && i < b.length; i += 4) {
      if (
        Math.abs(a[i]! - b[i]!) > 12 ||
        Math.abs(a[i + 1]! - b[i + 1]!) > 12 ||
        Math.abs(a[i + 2]! - b[i + 2]!) > 12
      ) {
        diff += 1;
      }
    }
    return diff;
  };

  for (const style of ["boxes", "symbols"] as const) {
    test(`Sample Six throws particles from the top edge in ${style} style`, async ({
      page,
    }) => {
      const folder =
        style === "boxes" ? s6Folder : join(workerTemp, "s6-particles-symbols");
      if (style === "symbols") {
        await mkdir(folder, { recursive: true });
        const copied = await copyGame(folder, "sample-six");
        const symGamePath = join(copied, "game.json");
        const symDoc = JSON.parse(await readFile(symGamePath, "utf8")) as {
          frontend: {
            children: {
              winPresentation: { settings: Record<string, unknown> };
            };
          };
        };
        symDoc.frontend.children.winPresentation.settings["highlight.style"] =
          "symbols";
        await writeFile(symGamePath, JSON.stringify(symDoc));
        await writeFile(
          join(copied, "math/rounds/big.json"),
          await readFile(join(s6Folder, "math/rounds/big.json")),
        );
        const srv = await startGameServer(copied, "big");
        const url = await clientUrl(copied, "s6-particles-symbols");
        await openGame(page, url, { width: 300, height: 169 });
        const restTop = await grabRaw(page);
        await holdTime(page);
        await startVerifiedSpin(page, srv);
        await page.clock.runFor(spinEndMs + 1350);
        const burstRaw = await grabRaw(page);
        const topBand = { x: 20, y: 4, width: 260, height: 51 };
        expect(
          countPixelDiff(
            cropRect(restTop, topBand),
            cropRect(burstRaw, topBand),
          ),
          "particles fall across the top band in symbols style",
        ).toBeGreaterThan(20);
        await page.clock.runFor(1600);
        assertAllSettled(srv, 1);
      } else {
        const srv = await startGameServer(folder, "big");
        const url = await clientUrl(folder, "s6");
        await openGame(page, url, { width: 300, height: 169 });
        const restTop = await grabRaw(page);
        await holdTime(page);
        await startVerifiedSpin(page, srv);
        await page.clock.runFor(spinEndMs + 1350);
        const burstRaw = await grabRaw(page);
        const topBand = { x: 20, y: 4, width: 260, height: 51 };
        expect(
          countPixelDiff(
            cropRect(restTop, topBand),
            cropRect(burstRaw, topBand),
          ),
          "particles fall across the top band in boxes style",
        ).toBeGreaterThan(20);
        await page.clock.runFor(1600);
        assertAllSettled(srv, 1);
      }
    });
  }

  test("20 wins in a row leave no lingering particles or figure clips", async ({
    page,
  }) => {
    const rounds = Array.from({ length: 20 }, () => "small").join(",");
    const srv = await startGameServer(s6Folder, rounds);
    const url = await clientUrl(s6Folder, "s6");
    const up = await openGame(page, url, { width: 300, height: 169 });
    await page.addScriptTag({
      type: "module",
      content: 'import { game } from "/src/index.ts"; window.__plGame = game;',
    });
    await page.waitForFunction(() => "__plGame" in window);
    await holdTime(page);
    for (let i = 0; i < 20; i++) {
      await startVerifiedSpin(page, srv);
      await page.clock.runFor(spinEndMs + 100);
      let state = await page.evaluate(() =>
        window.__plGame?.motionState?.("pocket-table"),
      );
      for (let step = 0; step < 30; step++) {
        if (
          state?.clips.some((c) => c.clip === "win-small") &&
          (state?.particles ?? 0) > 0
        ) {
          break;
        }
        await page.clock.runFor(32);
        state = await page.evaluate(() =>
          window.__plGame?.motionState?.("pocket-table"),
        );
      }
      expect(
        state?.clips.some((c) => c.clip === "win-small"),
        `round ${i + 1}: win-small must have started before skipping`,
      ).toBe(true);
      expect(
        state?.particles ?? 0,
        `round ${i + 1}: particles must have started before skipping`,
      ).toBeGreaterThan(0);
      await page.keyboard.press("Space");
      await page.clock.runFor(32);
      await expect(up).toBeEnabled();
    }
    await page.clock.runFor(600);
    const finalState = await page.evaluate(() =>
      window.__plGame?.motionState?.("pocket-table"),
    );
    expect(finalState?.particles).toBe(0);
    expect(finalState?.clips ?? []).toEqual([]);
    expect(finalState?.pictures["piece-gardener"]).toBe("piece-gardener-1");
    const settled = await grabRaw(page);
    const topBand = { x: 20, y: 4, width: 260, height: 51 };
    await page.clock.runFor(200);
    const settledLater = await grabRaw(page);
    expect(
      countPixelDiff(
        cropRect(settled, topBand),
        cropRect(settledLater, topBand),
      ),
      "no lingering particles moving in top band after 20 wins",
    ).toBe(0);
    assertAllSettled(srv, 20);
  });
});
