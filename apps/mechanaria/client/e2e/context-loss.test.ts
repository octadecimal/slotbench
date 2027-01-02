import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyArchive } from "@emotiona/consumer";
import { expect, test, type Page } from "@playwright/test";
import { formatMoney } from "mechanaria-engine-core/money";
import { checkRecordedRound } from "mechanaria-engine-core/wire";
import sharp from "sharp";
import { createServer as vite, type ViteDevServer } from "vite";
import type { openGame } from "../src/open-game.ts";
import {
  installContextLossProbe,
  loseAndRestoreAtMoment,
  verifyContextLossAt,
  watchContextLossErrors,
} from "./context-loss.ts";
import { boxesLook, copyGame, session, shortStops } from "./game-folder.ts";
import type {} from "./pages/stage.ts";
import { createServer, freePort } from "./server.ts";
import { listenToSpeakers, soundsInOrder } from "./speakers.ts";
import { drawLess, holdTime, startRound } from "./time.ts";
import { installWebGLMeter } from "./webgl-meter.ts";

declare global {
  interface Window {
    __ctxGame?: Awaited<ReturnType<typeof openGame>>;
    __silentDigitFailFired?: boolean;
  }
}

const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);
const compactLand = { width: 300, height: 169 } as const;
const compactPort = { width: 300, height: 500 } as const;

let workerTemp: string;
let serverPort: string;
let server: ReturnType<typeof createServer> | undefined;
let s6Folder: string;
let s6FastFolder: string;
let s6CornersFolder: string;
let s6SymbolsFolder: string;
let plFolder: string;
let s6Sounds: Readonly<Record<string, { readonly seconds: number }>>;
const devServers = new Map<string, ViteDevServer>();

async function startClient(folder: string, cacheKey: string) {
  const previous = process.env.MECHANARIA_GAME;
  const previousPort = process.env.MECHANARIA_SERVER_PORT;
  process.env.MECHANARIA_GAME = folder;
  process.env.MECHANARIA_SERVER_PORT = serverPort;
  try {
    const dev = await vite({
      configFile,
      clearScreen: false,
      logLevel: "silent",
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

async function exposeGame(page: Page) {
  await page.addScriptTag({
    type: "module",
    content: 'import { game } from "/src/index.ts"; window.__ctxGame = game;',
  });
  await page.waitForFunction(() => window.__ctxGame !== undefined);
}

async function elementCenter(page: Page, element: string) {
  const center = await page.evaluate((el) => {
    const corners = window.__ctxGame?.corners({
      scene: "pocket-table",
      element: el,
    });
    if (!corners) return undefined;
    const x = (corners[0].x + corners[1].x + corners[2].x + corners[3].x) / 4;
    const y = (corners[0].y + corners[1].y + corners[2].y + corners[3].y) / 4;
    return { x, y };
  }, element);
  if (!center) throw new Error(`Element "${element}" has no corners.`);
  return center;
}

async function finishHeldRound(page: Page) {
  const raise = page.getByRole("button", {
    name: "Raise the bet",
    exact: true,
  });
  for (let i = 0; i < 80; i++) {
    if (await raise.isEnabled()) break;
    await page.clock.runFor(200);
  }
  await expect(raise).toBeEnabled();
}

async function openHeldGame(
  page: Page,
  url: string,
  viewport: { readonly width: number; readonly height: number },
  options: { readonly useDrawLess?: boolean } = {},
) {
  await page.clock.install();
  await installContextLossProbe(page);
  await page.setViewportSize(viewport);
  const ready = session(page);
  await page.goto(url);
  await ready;
  await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
  await holdTime(page);
  if (options.useDrawLess !== false) {
    await drawLess(page);
  }
  await exposeGame(page);
}

async function elementBox(page: Page, element: string) {
  const box = await page.evaluate((el) => {
    const corners = window.__ctxGame?.corners({
      scene: "pocket-table",
      element: el,
    });
    if (!corners) return undefined;
    const xs = corners.map((p) => p.x);
    const ys = corners.map((p) => p.y);
    return {
      x0: Math.floor(Math.min(...xs)),
      y0: Math.floor(Math.min(...ys)),
      x1: Math.ceil(Math.max(...xs)),
      y1: Math.ceil(Math.max(...ys)),
    };
  }, element);
  if (!box) throw new Error(`Element "${element}" has no corners.`);
  return box;
}

async function readDisplayedWinMinor(page: Page): Promise<bigint> {
  const info = await page.evaluate(() => {
    const g = window.__ctxGame;
    if (!g) throw new Error("Game is not exposed.");
    const readStr = (key: string, fallback: string) => {
      const value = g.model.read(key);
      return typeof value === "string" ? value : fallback;
    };
    return {
      texts: g.texts(),
      balance: readStr("shown.balance", "0"),
      bet: readStr("chosen.bet", "0"),
      currency: readStr("session.currency", "EUR"),
      language: readStr("session.language", "en"),
    };
  });
  const sessionInfo = { currency: info.currency, language: info.language };
  const remaining = [...info.texts];
  for (const known of [
    formatMoney(info.balance, sessionInfo),
    formatMoney(info.bet, sessionInfo),
  ]) {
    const idx = remaining.indexOf(known);
    if (idx >= 0) remaining.splice(idx, 1);
  }
  const winText = remaining.find((t) => /\d/.test(t));
  if (!winText) return 0n;
  const digits = winText.replace(/\D/g, "");
  return digits === "" ? 0n : BigInt(digits);
}

async function advanceUntilCountRising(page: Page, finalWinMinor: bigint) {
  let shown = 0n;
  for (let i = 0; i < 120; i++) {
    shown = await readDisplayedWinMinor(page);
    if (shown > 0n && shown < finalWinMinor) break;
    await page.clock.runFor(50);
  }
  expect(
    shown > 0n && shown < finalWinMinor,
    `expected win count to be rising (0 < displayed < ${finalWinMinor}), got ${shown}`,
  ).toBe(true);
  return shown;
}

async function isPastGridRevealed(page: Page) {
  return page.evaluate(() => {
    const g = window.__ctxGame;
    if (!g) return false;
    const events = g.model.read("round.events");
    const cursor = Number(g.model.read("round.cursor") ?? 0);
    if (!Array.isArray(events)) return false;
    const gridIdx = events.findIndex(
      (e) =>
        e &&
        typeof e === "object" &&
        "payload" in e &&
        (e as { payload?: { kind?: string } }).payload?.kind ===
          "grid-revealed",
    );
    return gridIdx >= 0 && cursor >= gridIdx + 1;
  });
}

async function advanceUntilReelsRest(page: Page) {
  let rested = false;
  for (let i = 0; i < 120; i++) {
    rested = await isPastGridRevealed(page);
    if (rested) break;
    await page.clock.runFor(100);
  }
  expect(
    rested,
    "expected reels to finish spinning and enter win presentation (past grid-revealed)",
  ).toBe(true);
}

async function advanceUntilSpecialWin(page: Page) {
  let active = false;
  for (let i = 0; i < 140; i++) {
    active = await page.evaluate(
      () => window.__ctxGame?.model.read("specialWin.active") === true,
    );
    if (active) break;
    await page.clock.runFor(100);
  }
  expect(
    active,
    "expected specialWin.active to be true before context loss",
  ).toBe(true);
}

async function winningCellBoxes(
  page: Page,
  reelCells: {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
  },
  cols = 5,
  rows = 3,
) {
  const positions = await page.evaluate(() => {
    const events = window.__ctxGame?.model.read("round.events");
    if (!Array.isArray(events)) return [] as [number, number][];
    const seen = new Set<string>();
    const out: [number, number][] = [];
    for (const entry of events) {
      if (!entry || typeof entry !== "object" || !("payload" in entry)) {
        continue;
      }
      const payload = (
        entry as {
          payload?: {
            kind?: string;
            candidates?: {
              disposition?: string;
              positions?: readonly (readonly [number, number])[];
            }[];
          };
        }
      ).payload;
      if (payload?.kind !== "win-rules-evaluated") continue;
      for (const candidate of payload.candidates ?? []) {
        if (candidate.disposition !== "accepted") continue;
        for (const [col, row] of candidate.positions ?? []) {
          const key = `${col},${row}`;
          if (!seen.has(key)) {
            seen.add(key);
            out.push([col, row]);
          }
        }
      }
    }
    return out;
  });
  expect(
    positions.length,
    "expected accepted winning cell positions for round",
  ).toBeGreaterThan(0);
  const cellW = (reelCells.x1 - reelCells.x0) / cols;
  const cellH = (reelCells.y1 - reelCells.y0) / rows;
  return positions.map(([col, row]) => ({
    x0: Math.floor(reelCells.x0 + col * cellW),
    y0: Math.floor(reelCells.y0 + row * cellH),
    x1: Math.ceil(reelCells.x0 + (col + 1) * cellW),
    y1: Math.ceil(reelCells.y0 + (row + 1) * cellH),
  }));
}

async function captureWithoutWinBoxes(page: Page): Promise<Buffer> {
  // Hide only `win-outlines` at the exact held millisecond so the glow behind symbols
  // on `reel-board` and every symbol pose stay identical and subtract out.
  await page.evaluate(async () => {
    await window.__ctxGame!.stage.call("hide", {
      element: { scene: "pocket-table", element: "win-outlines" },
    });
  });
  try {
    return await page.locator("canvas").screenshot();
  } finally {
    await page.evaluate(async () => {
      await window.__ctxGame!.stage.call("show", {
        element: { scene: "pocket-table", element: "win-outlines" },
      });
    });
  }
}

async function countAddedGoldPixelsInBoxes(
  withBoxes: Buffer,
  withoutBoxes: Buffer,
  boxes: readonly {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
  }[],
) {
  const [pf, ps] = await Promise.all([
    sharp(withBoxes).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(withoutBoxes)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true }),
  ]);
  expect([pf.info.width, pf.info.height]).toEqual([
    ps.info.width,
    ps.info.height,
  ]);
  const w = pf.info.width;
  const h = pf.info.height;
  const visited = new Uint8Array(w * h);
  let count = 0;
  for (const box of boxes) {
    for (let y = Math.max(0, box.y0); y <= Math.min(h - 1, box.y1); y++) {
      for (let x = Math.max(0, box.x0); x <= Math.min(w - 1, box.x1); x++) {
        const idx = y * w + x;
        if (visited[idx]) continue;
        visited[idx] = 1;
        const o = idx * 4;
        const fr = pf.data[o]!;
        const fg = pf.data[o + 1]!;
        const fb = pf.data[o + 2]!;
        const sr = ps.data[o]!;
        const sg = ps.data[o + 1]!;
        const sb = ps.data[o + 2]!;
        const d = Math.max(
          Math.abs(fr - sr),
          Math.abs(fg - sg),
          Math.abs(fb - sb),
        );
        // Slice 5e changes win-box size, color/bevel, and arrival timing; adapt this
        // gold-color threshold and the arrival/pulse times below when Slice 5e lands.
        if (
          d > 20 &&
          fr >= 190 &&
          fg >= 150 &&
          fr - fb >= 45 &&
          fg - fb >= 20
        ) {
          count += 1;
        }
      }
    }
  }
  return count;
}

async function analyzeBoxInk(
  png: Buffer,
  box: {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
  },
) {
  const { data, info } = await sharp(png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const x0 = Math.max(0, box.x0);
  const y0 = Math.max(0, box.y0);
  const x1 = Math.min(info.width - 1, box.x1);
  const y1 = Math.min(info.height - 1, box.y1);
  const w = Math.max(0, x1 - x0 + 1);
  const h = Math.max(0, y1 - y0 + 1);
  const lum = new Uint8Array(w * h);
  let ink = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const o = (y * info.width + x) * 4;
      const v = Math.max(data[o]!, data[o + 1]!, data[o + 2]!);
      lum[(y - y0) * w + (x - x0)] = v;
      if (v > 180) ink += 1;
    }
  }
  return { w, h, ink, lum };
}

async function countDiffOutsideBox(
  a: Buffer,
  b: Buffer,
  exclude: {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
  },
  maxChannelDiff = 2,
) {
  const [pa, pb] = await Promise.all([
    sharp(a).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(b).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
  ]);
  expect([pa.info.width, pa.info.height]).toEqual([
    pb.info.width,
    pb.info.height,
  ]);
  let diff = 0;
  for (let y = 0; y < pa.info.height; y++) {
    for (let x = 0; x < pa.info.width; x++) {
      if (
        x >= exclude.x0 &&
        x <= exclude.x1 &&
        y >= exclude.y0 &&
        y <= exclude.y1
      ) {
        continue;
      }
      const o = (y * pa.info.width + x) * 4;
      const d = Math.max(
        Math.abs(pa.data[o]! - pb.data[o]!),
        Math.abs(pa.data[o + 1]! - pb.data[o + 1]!),
        Math.abs(pa.data[o + 2]! - pb.data[o + 2]!),
        Math.abs(pa.data[o + 3]! - pb.data[o + 3]!),
      );
      if (d > maxChannelDiff) diff += 1;
    }
  }
  return diff;
}

async function inspectQuietFrameAgainstSettled(
  frame: Buffer,
  settled: Buffer,
  winOutlines: {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
  },
  reelCells: {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
  },
  hudTop: number,
  figureBox?: {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
  },
) {
  const [pf, ps] = await Promise.all([
    sharp(frame).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(settled).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
  ]);
  expect([pf.info.width, pf.info.height]).toEqual([
    ps.info.width,
    ps.info.height,
  ]);
  const w = pf.info.width;
  const h = pf.info.height;
  const gridW = reelCells.x1 - reelCells.x0;
  const gridH = reelCells.y1 - reelCells.y0;
  const cellW = gridW / 5;
  const cellH = gridH / 3;

  let outsideDiff = 0;
  let insideCoreDiff = 0;
  let outlineChanged = 0;
  let outlineDarkened = 0;
  let outlineHighlight = 0;

  for (let y = 0; y < Math.min(h, hudTop); y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const fr = pf.data[o]!;
      const fg = pf.data[o + 1]!;
      const fb = pf.data[o + 2]!;
      const sr = ps.data[o]!;
      const sg = ps.data[o + 1]!;
      const sb = ps.data[o + 2]!;
      const d = Math.max(
        Math.abs(fr - sr),
        Math.abs(fg - sg),
        Math.abs(fb - sb),
      );
      const inFigure =
        figureBox !== undefined &&
        x >= figureBox.x0 - 2 &&
        x <= figureBox.x1 + 2 &&
        y >= figureBox.y0 - 2 &&
        y <= figureBox.y1 + 2;
      if (inFigure) continue;
      const inOutlines =
        x >= winOutlines.x0 &&
        x <= winOutlines.x1 &&
        y >= winOutlines.y0 &&
        y <= winOutlines.y1;
      if (!inOutlines) {
        if (d > 2) outsideDiff += 1;
        continue;
      }
      if (d > 4) {
        outlineChanged += 1;
        // Plain box (#ffd34d) never casts a dark shadow below the settled scene (reducing
        // red and green channels together) and never draws cream-white bevel or running-light
        // highlights (high blue channel).
        if (fr < sr - 14 && fg < sg - 14) {
          outlineDarkened += 1;
        }
        if (fr >= 225 && fg >= 215 && fb >= 165 && fb > sb + 35) {
          outlineHighlight += 1;
        }
      }
      if (
        x >= reelCells.x0 &&
        x <= reelCells.x1 &&
        y >= reelCells.y0 &&
        y <= reelCells.y1
      ) {
        const rx = ((x - reelCells.x0) % cellW) / cellW;
        const ry = ((y - reelCells.y0) % cellH) / cellH;
        if (rx >= 0.25 && rx <= 0.75 && ry >= 0.25 && ry <= 0.75 && d > 4) {
          insideCoreDiff += 1;
        }
      }
    }
  }
  return {
    outsideDiff,
    insideCoreDiff,
    outlineChanged,
    outlineDarkened,
    outlineHighlight,
  };
}

async function countOrangePixelsInBox(
  png: Buffer,
  box: {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
  },
) {
  const { data, info } = await sharp(png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let count = 0;
  for (
    let y = Math.max(0, box.y0);
    y <= Math.min(info.height - 1, box.y1);
    y++
  ) {
    for (
      let x = Math.max(0, box.x0);
      x <= Math.min(info.width - 1, box.x1);
      x++
    ) {
      const o = (y * info.width + x) * 4;
      const r = data[o]!;
      const g = data[o + 1]!;
      const b = data[o + 2]!;
      if (r > 170 && r - b > 80 && g > 50) count += 1;
    }
  }
  return count;
}

test.describe("graphics context loss recovery", () => {
  test.beforeAll(async ({ browserName }, info) => {
    void browserName;
    workerTemp = await mkdtemp(
      join(tmpdir(), `mechanaria-ctxloss-w${info.workerIndex}-`),
    );
    serverPort = String(await freePort());
    s6Folder = await copyGame(workerTemp, "sample-six");
    await boxesLook(s6Folder);
    // Write Sample Six round 265 (8x bet big win) for the exact plan repro.
    const tarBytes = await readFile(join(s6Folder, "math/sample-six.tar"));
    const verified = verifyArchive(tarBytes);
    if (!verified.ok) throw new Error("Bad sample-six archive.");
    const raw265 = verified.archive.rounds[265];
    if (!raw265) throw new Error("Missing round 265.");
    const checked265 = checkRecordedRound(raw265);
    if (!checked265.ok) throw new Error("Invalid round 265.");
    await mkdir(join(s6Folder, "math/rounds"), { recursive: true });
    await writeFile(
      join(s6Folder, "math/rounds/r265.json"),
      JSON.stringify(checked265.value),
    );

    // Fast-spin copy for non-spin context-loss tests (win boxes, counts, chrome).
    const fastParent = join(workerTemp, "fast-parent");
    await mkdir(fastParent);
    s6FastFolder = await copyGame(fastParent, "sample-six");
    await shortStops(s6FastFolder);
    await boxesLook(s6FastFolder);
    await mkdir(join(s6FastFolder, "math/rounds"), { recursive: true });
    await writeFile(
      join(s6FastFolder, "math/rounds/r265.json"),
      JSON.stringify(checked265.value),
    );

    // Second Sample Six copy configured with `corners` win boxes.
    const cornersParent = join(workerTemp, "corners-parent");
    await mkdir(cornersParent);
    s6CornersFolder = await copyGame(cornersParent, "sample-six");
    await shortStops(s6CornersFolder);
    await boxesLook(s6CornersFolder);
    await writeFile(
      join(s6CornersFolder, "math/rounds/r265.json"),
      JSON.stringify(checked265.value),
    );
    const gameJsonPath = join(s6CornersFolder, "game.json");
    const gameDoc = JSON.parse(await readFile(gameJsonPath, "utf8")) as {
      frontend: {
        children: { winPresentation: { settings: Record<string, unknown> } };
      };
    };
    gameDoc.frontend.children.winPresentation.settings["highlight.kind"] =
      "corners";
    await writeFile(gameJsonPath, JSON.stringify(gameDoc));

    // Third Sample Six copy configured with `symbols` win style (short stops, keeping pull-back).
    const symbolsParent = join(workerTemp, "symbols-parent");
    await mkdir(symbolsParent);
    s6SymbolsFolder = await copyGame(symbolsParent, "sample-six");
    await writeFile(
      join(s6SymbolsFolder, "math/rounds/r265.json"),
      JSON.stringify(checked265.value),
    );
    const symGamePath = join(s6SymbolsFolder, "game.json");
    const symGameDoc = JSON.parse(await readFile(symGamePath, "utf8")) as {
      frontend: {
        children: {
          reelSet: { settings: Record<string, unknown> };
          winPresentation: { settings: Record<string, unknown> };
        };
      };
    };
    Object.assign(symGameDoc.frontend.children.reelSet.settings, {
      stagger: 80,
      minSpinMs: 0,
      springMs: 0,
      tensionCount: 0,
    });
    // The glowing winners over the dark sheet, and a plain box on a quiet return.
    Object.assign(symGameDoc.frontend.children.winPresentation.settings, {
      "highlight.style": "symbols",
      "highlight.dim": 0,
      "highlight.quiet": "box",
    });
    await writeFile(symGamePath, JSON.stringify(symGameDoc));

    plFolder = await copyGame(workerTemp, "pocket-lines");
    const s6Manifest = JSON.parse(
      await readFile(join(s6Folder, "assets/manifest.json"), "utf8"),
    ) as { sounds: Readonly<Record<string, { readonly seconds: number }>> };
    s6Sounds = s6Manifest.sounds;
  });

  test.afterEach(async () => {
    await server?.end();
    server = undefined;
  });

  test.afterAll(async () => {
    await server?.end();
    for (const dev of devServers.values()) await dev.close();
    devServers.clear();
    if (workerTemp) await rm(workerTemp, { recursive: true, force: true });
  });

  test("Sample Six big win (r265 at 844x390) binds >16 textures in one draw call, restores spin button whole, uploads nothing twice, and completes the round", async ({
    page,
  }) => {
    // This test intentionally uses 1200x675 -> 844x390 at density 1 to match the exact
    // 51x51 spin-button coordinates (x 583..633, y 339..389) where the PixiJS >16-unit
    // context-restore fault was observed.
    const watcher = watchContextLossErrors(page);
    try {
      await startGameServer(s6Folder, "r265,loss");
      const url = await clientUrl(s6Folder, "s6");
      await installWebGLMeter(page);
      await openHeldGame(
        page,
        url,
        { width: 1200, height: 675 },
        { useDrawLess: false },
      );

      await page.setViewportSize({ width: 844, height: 390 });
      await page.clock.runFor(64);

      await verifyContextLossAt(page, {
        name: "Sample Six r265 at 2120 ms (844x390)",
        reach: async (p) => {
          await startRound(p);
          await p.clock.runFor(2120);
          await p.evaluate(() => window.__mechanariaWebGLMeter!.reset());
        },
        options: {
          minRealTexturesInDraw: 17,
          checkBefore: async (before) => {
            const orangePx = await countOrangePixelsInBox(before, {
              x0: 583,
              y0: 339,
              x1: 633,
              y1: 389,
            });
            expect(
              orangePx,
              "spin button at x 583..633, y 339..389 must show orange art before loss",
            ).toBeGreaterThan(200);
          },
        },
      });

      // Verify nothing (neither scene ImageBitmaps nor digit/box HTMLCanvas uploads) was
      // uploaded twice to the same restored texture id, and assert that both source kinds
      // (including the ready-digit atlas canvas) were actually observed.
      const restoreSnap = await page.evaluate(() =>
        window.__mechanariaWebGLMeter!.snapshot(),
      );
      const uploadsByTex = new Map<
        string,
        {
          readonly fn: string;
          readonly width: number;
          readonly height: number;
          readonly drawnText: string;
          readonly texRole: string;
        }[]
      >();
      let imageBitmapUploads = 0;
      let htmlCanvasUploads = 0;
      let digitAtlasUploads = 0;
      for (const u of restoreSnap.uploads) {
        if (u.sourceKind === "ImageBitmap" || u.sourceKind === "HTMLCanvas") {
          if (u.sourceKind === "ImageBitmap") imageBitmapUploads += 1;
          else {
            htmlCanvasUploads += 1;
            if (u.width > u.height * 4) digitAtlasUploads += 1;
          }
          // Pixi's CanvasTextSystem reuses pooled Po2 textures across distinct Text labels
          // (e.g. warmup "€999.00" then a HUD label); key text uploads by drawnText as well
          // so reusing a pooled texture for a different string is allowed while uploading
          // the same text, digit atlas, box stamp, or ImageBitmap twice to one texture fails.
          const key =
            u.texRole === "text"
              ? `${u.sourceKind}:${u.texId}:${u.drawnText}`
              : `${u.sourceKind}:${u.texId}`;
          const list = uploadsByTex.get(key) ?? [];
          list.push({
            fn: u.fn,
            width: u.width,
            height: u.height,
            drawnText: u.drawnText,
            texRole: u.texRole,
          });
          uploadsByTex.set(key, list);
        }
      }
      expect(
        imageBitmapUploads,
        "must observe restored ImageBitmap uploads",
      ).toBeGreaterThan(0);
      expect(
        htmlCanvasUploads,
        "must observe restored HTMLCanvas uploads",
      ).toBeGreaterThan(0);
      expect(
        digitAtlasUploads,
        "must observe exactly one restored ready-digit atlas HTMLCanvas upload",
      ).toBe(1);
      for (const [key, list] of uploadsByTex) {
        // The stage warms up with this amount, which is also this round's balance. With
        // some fonts both get the same pooled texture, so it may be uploaded once for each.
        const most = list[0]?.drawnText === "€999.00" ? 2 : 1;
        expect(
          list.length,
          `restored ${key} must be uploaded at most ${most} times, not ${list.length} (${JSON.stringify(list)})`,
        ).toBeLessThanOrEqual(most);
      }

      // The round continues cleanly to the exact 8x win amount and a next spin starts.
      await finishHeldRound(page);
      expect(
        await page.evaluate(() => ({
          lifecycle: window.__ctxGame!.model.read("lifecycle"),
          win: window.__ctxGame!.model.read("shown.win"),
          balance: window.__ctxGame!.model.read("shown.balance"),
        })),
      ).toEqual({ lifecycle: "idle", win: "800", balance: "100700" });

      await startRound(page);
      await finishHeldRound(page);
      expect(
        await page.evaluate(() =>
          window.__ctxGame!.model.read("shown.balance"),
        ),
      ).toBe("100600");
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
    }
  });

  test("Sample Six big win (r265): silent WebGL error on restored digit atlas upload falls back immediately so the amount stays visible", async ({
    page,
  }) => {
    const watcher = watchContextLossErrors(page);
    try {
      await startGameServer(s6Folder, "r265");
      const url = await clientUrl(s6Folder, "s6");
      await openHeldGame(page, url, { width: 480, height: 270 });

      await startRound(page);
      const shownMinor = await advanceUntilCountRising(page, 800n);
      const winBox = await elementBox(page, "win-readout");

      // Inject one silent WebGL INVALID_VALUE (without throwing) on the first digit-atlas
      // HTMLCanvasElement upload during context restore.
      await page.evaluate(() => {
        const probe = window.__mechanariaContextLoss;
        if (!probe) throw new Error("Missing context loss probe.");
        const { gl } = probe;
        const origTexImage = gl.texImage2D.bind(gl);
        let armed = false;
        let fired = false;
        document.querySelector("canvas")?.addEventListener(
          "webglcontextlost",
          () => {
            armed = true;
          },
          { once: true },
        );
        gl.texImage2D = function (...args: unknown[]) {
          const canvasArg = args.find(
            (a): a is HTMLCanvasElement => a instanceof HTMLCanvasElement,
          );
          if (
            armed &&
            !fired &&
            canvasArg &&
            canvasArg.width > canvasArg.height * 4
          ) {
            fired = true;
            window.__silentDigitFailFired = true;
            // Emit a genuine WebGL INVALID_VALUE without throwing and without uploading.
            origTexImage(
              gl.TEXTURE_2D,
              -1,
              gl.RGBA,
              1,
              1,
              0,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              null,
            );
            return;
          }
          Reflect.apply(origTexImage, gl, args);
        };
      });

      const report = await loseAndRestoreAtMoment(page, {
        comparePixels: false,
      });
      expect(
        await page.evaluate(() => window.__silentDigitFailFired === true),
        "silent WebGL upload failure on restored digit atlas must have fired",
      ).toBe(true);
      expect(
        await readDisplayedWinMinor(page),
        "displayed win amount must stay unchanged after fallback",
      ).toBe(shownMinor);

      // Everything outside the win-readout panel must match pixel-for-pixel.
      expect(
        await countDiffOutsideBox(report.before, report.after, winBox),
        "pixels outside win-readout must restore identically",
      ).toBe(0);

      // Inside win-readout, the amount must remain visibly drawn (ordinary Pixi Text fallback).
      const beforeInk = await analyzeBoxInk(report.before, winBox);
      const afterInk = await analyzeBoxInk(report.after, winBox);
      expect(
        beforeInk.ink,
        "win-readout must show white text before loss",
      ).toBeGreaterThan(80);
      expect(
        afterInk.ink,
        `win amount vanished after silent digit upload failure (beforeInk=${beforeInk.ink}, afterInk=${afterInk.ink})`,
      ).toBeGreaterThanOrEqual(Math.round(beforeInk.ink * 0.75));
      let diffPx = 0;
      for (let i = 0; i < beforeInk.lum.length; i++) {
        if (Math.abs(beforeInk.lum[i]! - afterInk.lum[i]!) > 48) diffPx += 1;
      }
      expect(
        diffPx / beforeInk.ink,
        `restored fallback win amount differed too much (${diffPx}/${beforeInk.ink})`,
      ).toBeLessThan(0.25);

      await finishHeldRound(page);
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
    }
  });

  for (const [layout, viewport] of [
    ["landscape", compactLand],
    ["portrait", compactPort],
  ] as const) {
    test(`Sample Six ${layout}: rest, held/disabled button, spinning, first box, big-win count, and special-win sign`, async ({
      page,
    }) => {
      const watcher = watchContextLossErrors(page);
      try {
        await startGameServer(s6Folder, "r265,feature,tension-miss,loss");
        const url = await clientUrl(s6Folder, "s6");
        await openHeldGame(page, url, viewport);

        // 1. At rest (also covers disabled "Lower the bet" button at min bet).
        await expect(
          page.getByRole("button", { name: "Lower the bet", exact: true }),
        ).toBeDisabled();
        await verifyContextLossAt(page, {
          name: `Sample Six ${layout} rest + disabled bet-minus`,
          reach: async () => {},
        });

        // 2. While Spin button is held down (depressed by 6 scene px).
        const spinPos = await elementCenter(page, "spin-button");
        await verifyContextLossAt(page, {
          name: `Sample Six ${layout} held spin button`,
          reach: async (p) => {
            await p.mouse.move(spinPos.x, spinPos.y);
            await p.mouse.down();
            await p.clock.runFor(32);
          },
        });
        // Slide off before releasing so no spin starts yet.
        await page.mouse.move(2, 2);
        await page.mouse.up();
        await page.clock.runFor(32);

        // 3. During pull-back (80 ms after spin start).
        await verifyContextLossAt(page, {
          name: `Sample Six ${layout} pull-back`,
          reach: async (p) => {
            await startRound(p);
            await p.clock.runFor(80);
          },
        });

        // 4. At full speed with motion blur (800 ms after spin start).
        await verifyContextLossAt(page, {
          name: `Sample Six ${layout} full speed`,
          reach: async (p) => {
            await p.clock.runFor(720);
          },
        });

        // 5. During reel 0 spring (1320 ms after spin start).
        await verifyContextLossAt(page, {
          name: `Sample Six ${layout} spring`,
          reach: async (p) => {
            await p.clock.runFor(520);
          },
        });

        // 6. At the first box (reels have rested, boxes arriving).
        const s6Cells = await elementBox(page, "reel-cells");
        const firstBoxReport = await verifyContextLossAt(page, {
          name: `Sample Six ${layout} first box`,
          reach: async (p) => {
            await advanceUntilReelsRest(p);
            await p.clock.runFor(250);
          },
        });
        const s6WinBoxes = await winningCellBoxes(page, s6Cells);
        const firstBoxNoBox = await captureWithoutWinBoxes(page);
        expect(
          await countAddedGoldPixelsInBoxes(
            firstBoxReport.before,
            firstBoxNoBox,
            s6WinBoxes,
          ),
          `Sample Six ${layout} first box must actually be drawn before context loss`,
        ).toBeGreaterThan(30);

        // 7. While the count of a big win rises (0 < displayed < 800).
        await verifyContextLossAt(page, {
          name: `Sample Six ${layout} big-win count rising`,
          reach: async (p) => {
            await advanceUntilCountRising(p, 800n);
          },
        });

        await finishHeldRound(page);
        expect(
          await page.evaluate(() => window.__ctxGame!.model.read("shown.win")),
        ).toBe("800");

        // 8. During a special win's sign and look transition.
        await verifyContextLossAt(page, {
          name: `Sample Six ${layout} special-win sign`,
          reach: async (p) => {
            await startRound(p);
            await advanceUntilSpecialWin(p);
            await p.clock.runFor(250);
          },
        });

        await finishHeldRound(page);

        // 9. During tension with background darkening (tension-miss round).
        await verifyContextLossAt(page, {
          name: `Sample Six ${layout} tension`,
          reach: async (p) => {
            await startRound(p);
            await p.clock.runFor(2200);
            expect(
              await isPastGridRevealed(p),
              "tension must still be spinning before context loss",
            ).toBe(false);
          },
        });

        await finishHeldRound(page);
        // Next spin starts and completes cleanly after all recoveries.
        await startRound(page);
        await finishHeldRound(page);
        expect(watcher.problems).toEqual([]);
      } finally {
        watcher.stop();
      }
    });

    test(`Pocket Lines ${layout}: rest, held/disabled button, spinning, first box, and largest-win count`, async ({
      page,
    }) => {
      const watcher = watchContextLossErrors(page);
      try {
        await startGameServer(plFolder, "largest-win,loss");
        const url = await clientUrl(plFolder, "pl");
        await openHeldGame(page, url, viewport);

        // 1. At rest + disabled "Lower the bet" at minimum bet.
        await expect(
          page.getByRole("button", { name: "Lower the bet", exact: true }),
        ).toBeDisabled();
        await verifyContextLossAt(page, {
          name: `Pocket Lines ${layout} rest + disabled bet-minus`,
          reach: async () => {},
        });

        // 2. While Spin button is held down.
        const spinPos = await elementCenter(page, "spin-button");
        await verifyContextLossAt(page, {
          name: `Pocket Lines ${layout} held spin button`,
          reach: async (p) => {
            await p.mouse.move(spinPos.x, spinPos.y);
            await p.mouse.down();
            await p.clock.runFor(32);
          },
        });
        await page.mouse.move(2, 2);
        await page.mouse.up();
        await page.clock.runFor(32);

        // 3. While reels spin.
        await verifyContextLossAt(page, {
          name: `Pocket Lines ${layout} spinning`,
          reach: async (p) => {
            await startRound(p);
            await p.clock.runFor(400);
          },
        });

        // 4. At the first box.
        const plCells = await elementBox(page, "reel-cells");
        const plFirstBox = await verifyContextLossAt(page, {
          name: `Pocket Lines ${layout} first box`,
          reach: async (p) => {
            await advanceUntilReelsRest(p);
            await p.clock.runFor(250);
          },
        });
        const plWinBoxes = await winningCellBoxes(page, plCells);
        const plFirstBoxNoBox = await captureWithoutWinBoxes(page);
        expect(
          await countAddedGoldPixelsInBoxes(
            plFirstBox.before,
            plFirstBoxNoBox,
            plWinBoxes,
          ),
          `Pocket Lines ${layout} first box must actually be drawn before context loss`,
        ).toBeGreaterThan(30);

        // 5. While the count of the largest win rises (0 < displayed < 400).
        await verifyContextLossAt(page, {
          name: `Pocket Lines ${layout} largest-win count rising`,
          reach: async (p) => {
            await advanceUntilCountRising(p, 400n);
          },
        });

        await finishHeldRound(page);
        expect(
          await page.evaluate(() => window.__ctxGame!.model.read("shown.win")),
        ).toBe("400");

        // Next spin starts and finishes cleanly.
        await startRound(page);
        await finishHeldRound(page);
        expect(watcher.problems).toEqual([]);
      } finally {
        watcher.stop();
      }
    });
  }

  for (const [kind, getFolder, cacheKey] of [
    ["gilded", () => s6FastFolder, "s6-fast"],
    ["corners", () => s6CornersFolder, "s6-corners"],
  ] as const) {
    test(`Sample Six ${kind} boxes: arrival and pulse recover identically in landscape and portrait`, async ({
      page,
    }) => {
      const watcher = watchContextLossErrors(page);
      try {
        const folder = getFolder();
        await startGameServer(folder, "r265,r265");
        const url = await clientUrl(folder, cacheKey);
        await openHeldGame(page, url, compactLand);

        // Slice 5e changes win-box size and arrival timing; adapt the 1480 ms arrival /
        // +720 ms pulse times and the > 30 added-gold pixel threshold when Slice 5e lands.
        const assertBoxesVisible = async (
          withBoxes: Buffer,
          withoutBoxes: Buffer,
          boxes: readonly {
            readonly x0: number;
            readonly y0: number;
            readonly x1: number;
            readonly y1: number;
          }[],
          label: string,
        ) => {
          const goldPx = await countAddedGoldPixelsInBoxes(
            withBoxes,
            withoutBoxes,
            boxes,
          );
          expect(
            goldPx,
            `${label} must show added golden win box pixels inside winning cells vs the same moment without win-outlines (saw ${goldPx})`,
          ).toBeGreaterThan(30);
        };

        // Landscape arrival (mid-reveal after reels rest) and pulse (+720 ms).
        const landCells = await elementBox(page, "reel-cells");
        const landArrival = await verifyContextLossAt(page, {
          name: `${kind} landscape arrival`,
          reach: async (p) => {
            await startRound(p);
            await advanceUntilReelsRest(p);
            await p.clock.runFor(250);
          },
        });
        const landWinBoxes = await winningCellBoxes(page, landCells);
        const landArrivalNoBox = await captureWithoutWinBoxes(page);
        await assertBoxesVisible(
          landArrival.before,
          landArrivalNoBox,
          landWinBoxes,
          `${kind} landscape arrival`,
        );

        const landPulse = await verifyContextLossAt(page, {
          name: `${kind} landscape pulse`,
          reach: async (p) => {
            await p.clock.runFor(720);
          },
        });
        const landPulseNoBox = await captureWithoutWinBoxes(page);
        await assertBoxesVisible(
          landPulse.before,
          landPulseNoBox,
          landWinBoxes,
          `${kind} landscape pulse`,
        );
        await finishHeldRound(page);

        // Portrait arrival and pulse.
        await page.setViewportSize(compactPort);
        await page.clock.runFor(64);
        const portCells = await elementBox(page, "reel-cells");
        const portArrival = await verifyContextLossAt(page, {
          name: `${kind} portrait arrival`,
          reach: async (p) => {
            await startRound(p);
            await advanceUntilReelsRest(p);
            await p.clock.runFor(250);
          },
        });
        const portWinBoxes = await winningCellBoxes(page, portCells);
        const portArrivalNoBox = await captureWithoutWinBoxes(page);
        await assertBoxesVisible(
          portArrival.before,
          portArrivalNoBox,
          portWinBoxes,
          `${kind} portrait arrival`,
        );

        const portPulse = await verifyContextLossAt(page, {
          name: `${kind} portrait pulse`,
          reach: async (p) => {
            await p.clock.runFor(720);
          },
        });
        const portPulseNoBox = await captureWithoutWinBoxes(page);
        await assertBoxesVisible(
          portPulse.before,
          portPulseNoBox,
          portWinBoxes,
          `${kind} portrait pulse`,
        );
        await finishHeldRound(page);
        expect(watcher.problems).toEqual([]);
      } finally {
        watcher.stop();
      }
    });
  }

  test("Sample Six symbols style: glowing winners, dark sheet, and early-spin fade recover identically in landscape and portrait", async ({
    page,
  }) => {
    const watcher = watchContextLossErrors(page);
    try {
      await startGameServer(s6SymbolsFolder, "r265,loss,r265,line-win");
      const url = await clientUrl(s6SymbolsFolder, "s6-symbols");
      await openHeldGame(page, url, compactLand);

      // 1. Landscape settled symbols win (dark sheet + pre-baked symbol glows + promoted winners).
      await verifyContextLossAt(page, {
        name: "symbols landscape big win",
        reach: async (p) => {
          await startRound(p);
          await advanceUntilReelsRest(p);
          // The count starts once the wins are marked, about 600 ms after the reels are at rest.
          await p.clock.runFor(1000);
          expect(
            await readDisplayedWinMinor(p),
            "symbols landscape big win must show rising/settled win amount before context loss",
          ).toBeGreaterThan(0n);
        },
      });
      await finishHeldRound(page);

      // 2. Early-spin leaving fade (100 ms into leaving, then 112 ms into new spin).
      await verifyContextLossAt(page, {
        name: "symbols landscape early-spin fade",
        reach: async (p) => {
          await p.clock.runFor(96);
          await startRound(p);
          await p.clock.runFor(112);
        },
      });
      await finishHeldRound(page);

      // 3. Portrait settled symbols win.
      await page.setViewportSize(compactPort);
      await page.clock.runFor(64);
      await verifyContextLossAt(page, {
        name: "symbols portrait big win",
        reach: async (p) => {
          await startRound(p);
          await advanceUntilReelsRest(p);
          await p.clock.runFor(1000);
          expect(
            await readDisplayedWinMinor(p),
            "symbols portrait big win must show rising/settled win amount before context loss",
          ).toBeGreaterThan(0n);
        },
      });
      await finishHeldRound(page);

      // 4. Quiet return <= bet in symbols style (plain box only, zero sheet/glow).
      const quietCells = await elementBox(page, "reel-cells");
      const quietReport = await verifyContextLossAt(page, {
        name: "symbols portrait quiet return",
        reach: async (p) => {
          await startRound(p);
          await advanceUntilReelsRest(p);
          await p.clock.runFor(250);
        },
      });
      const quietBoxes = await winningCellBoxes(page, quietCells);
      const quietNoBox = await captureWithoutWinBoxes(page);
      expect(
        await countAddedGoldPixelsInBoxes(
          quietReport.before,
          quietNoBox,
          quietBoxes,
        ),
        "symbols portrait quiet return must show its plain win box before context loss",
      ).toBeGreaterThan(20);
      await finishHeldRound(page);
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
    }
  });

  test("Sample Six figure moments (wind-up, change, in the air, particles, way-back) recover cleanly on context loss", async ({
    page,
  }) => {
    const watcher = watchContextLossErrors(page);
    try {
      await startGameServer(s6Folder, "r265,r265");
      const url = await clientUrl(s6Folder, "s6");
      await openHeldGame(page, url, compactLand);

      const readMotion = () =>
        page.evaluate(() => window.__ctxGame?.motionState?.("pocket-table"));
      const stepUntil = async (
        label: string,
        predicate: (
          s: NonNullable<Awaited<ReturnType<typeof readMotion>>>,
        ) => boolean,
        maxSteps = 80,
        stepMs = 16,
      ) => {
        for (let i = 0; i < maxSteps; i++) {
          const s = await readMotion();
          if (s && predicate(s)) return s;
          await page.clock.runFor(stepMs);
        }
        const last = await readMotion();
        throw new Error(
          `Did not reach moment "${label}" (last state: ${JSON.stringify(last)})`,
        );
      };

      // 1. Wind-up (win-big started after full weighted spin, still resting picture, figure squashing down).
      await verifyContextLossAt(page, {
        name: "figure wind-up",
        reach: async (p) => {
          await startRound(p);
          await p.clock.runFor(2000);
          const s = await stepUntil(
            "figure wind-up",
            (m) => {
              const clip = m.clips.find((c) => c.clip === "win-big");
              return (
                Boolean(clip) &&
                clip!.elapsed >= 32 &&
                clip!.elapsed < 160 &&
                m.pictures["piece-gardener"] === "piece-gardener-1" &&
                (m.rigTopY["piece-gardener"] ?? 0) > 2
              );
            },
            100,
            16,
          );
          expect(s.pictures["piece-gardener"]).toBe("piece-gardener-1");
          expect(s.rigTopY["piece-gardener"]).toBeGreaterThan(2);
        },
      });
      // 2. Picture change at push-off (win-big switched to cheer picture).
      await verifyContextLossAt(page, {
        name: "figure picture change",
        reach: async () => {
          const s = await stepUntil(
            "figure picture change",
            (m) => {
              const clip = m.clips.find((c) => c.clip === "win-big");
              return (
                Boolean(clip) &&
                clip!.elapsed >= 165 &&
                clip!.elapsed <= 280 &&
                m.pictures["piece-gardener"] === "piece-gardener-cheer-1"
              );
            },
            30,
            16,
          );
          expect(s.pictures["piece-gardener"]).toBe("piece-gardener-cheer-1");
        },
      });
      // 3. In the air near peak (win-big cheering and lifted high upward).
      await verifyContextLossAt(page, {
        name: "figure in the air",
        reach: async () => {
          const s = await stepUntil(
            "figure in the air",
            (m) => {
              const clip = m.clips.find((c) => c.clip === "win-big");
              return (
                Boolean(clip) &&
                m.pictures["piece-gardener"] === "piece-gardener-cheer-1" &&
                (m.rigTopY["piece-gardener"] ?? 0) < -25
              );
            },
            30,
            16,
          );
          expect(s.rigTopY["piece-gardener"]).toBeLessThan(-25);
        },
      });
      // 4. Particles in the air (front + back bursts active, live particle sprites drawn).
      await verifyContextLossAt(page, {
        name: "particles in the air",
        reach: async (p) => {
          await p.clock.runFor(700);
          const s = await stepUntil(
            "particles in the air",
            (m) =>
              m.clips.some((c) => c.clip === "particles-big") &&
              m.particles >= 10,
            40,
            32,
          );
          expect(s.particles).toBeGreaterThanOrEqual(10);
        },
      });
      // 5. Way-back after win length (2700 ms) finishes.
      await verifyContextLossAt(page, {
        name: "figure way-back",
        reach: async (p) => {
          await p.clock.runFor(1200);
          const s = await stepUntil(
            "figure way-back",
            (m) => {
              const wb = m.clips.find((c) => c.clip === "way-back");
              return (
                Boolean(wb) &&
                wb!.elapsed >= 16 &&
                wb!.elapsed < 340 &&
                !m.clips.some((c) => c.clip === "win-big")
              );
            },
            100,
            32,
          );
          expect(s.clips.some((c) => c.clip === "way-back")).toBe(true);
          expect(s.clips.some((c) => c.clip === "win-big")).toBe(false);
        },
      });
      await finishHeldRound(page);

      // Second spin starts and settles cleanly after restoring every moment.
      await startRound(page);
      await finishHeldRound(page);
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
    }
  });

  test("two consecutive losses and a turn between loss and restore keep the round and next spin intact", async ({
    page,
  }) => {
    const watcher = watchContextLossErrors(page);
    try {
      await startGameServer(s6FastFolder, "r265,loss");
      const url = await clientUrl(s6FastFolder, "s6-fast");
      await openHeldGame(page, url, compactLand);

      // 1. Two losses one after the other mid-count.
      await verifyContextLossAt(page, {
        name: "two consecutive losses during big win",
        reach: async (p) => {
          await startRound(p);
          await advanceUntilCountRising(p, 800n);
        },
        options: { cycles: 2 },
      });

      // 2. Turn from landscape to portrait while the graphics context is lost.
      await loseAndRestoreAtMoment(page, {
        comparePixels: false,
        whileLost: async () => {
          await page.setViewportSize(compactPort);
        },
      });
      const restoredBox = await page.locator("canvas").boundingBox();
      expect(restoredBox).not.toBeNull();
      expect(Math.round(restoredBox!.width)).toBe(compactPort.width);
      expect(Math.round(restoredBox!.height)).toBe(compactPort.height);

      // Round finishes with exact amount and next spin works in portrait.
      await finishHeldRound(page);
      expect(
        await page.evaluate(() => ({
          win: window.__ctxGame!.model.read("shown.win"),
          balance: window.__ctxGame!.model.read("shown.balance"),
        })),
      ).toEqual({ win: "800", balance: "100700" });

      await startRound(page);
      await finishHeldRound(page);
      expect(
        await page.evaluate(() =>
          window.__ctxGame!.model.read("shown.balance"),
        ),
      ).toBe("100600");
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
    }
  });

  test("losing spin and return equal to bet show nothing celebratory right after graphics come back", async ({
    page,
  }) => {
    const watcher = watchContextLossErrors(page);
    try {
      // Sample Six `line-win` pays 1x bet (not celebrated); `loss` pays 0.
      await startGameServer(s6FastFolder, "loss,line-win,loss");
      const url = await clientUrl(s6FastFolder, "s6-fast");
      await listenToSpeakers(page);
      await openHeldGame(page, url, compactLand);

      const winOutlines = await elementBox(page, "win-outlines");
      const reelCells = await elementBox(page, "reel-cells");
      const figureBox = await elementBox(page, "piece-gardener");
      const balanceBox = await elementBox(page, "balance-readout");
      const spinBox = await elementBox(page, "spin-button");
      const hudTop = Math.min(balanceBox.y0, spinBox.y0) - 4;
      const assertNoSignOrPose = async (label: string) => {
        const state = await page.evaluate(() => ({
          specialSign: window.__ctxGame?.corners({
            scene: "pocket-table",
            element: "special-win",
          }),
        }));
        expect(
          state.specialSign,
          `${label}: no special-win sign`,
        ).toBeUndefined();
      };

      // 1. Losing round: context loss right after reels rest shows no celebration.
      const lossReport = await verifyContextLossAt(page, {
        name: "losing spin after reels rest",
        reach: async (p) => {
          await startRound(p);
          await finishHeldRound(p);
          await assertNoSignOrPose("loss before context loss");
        },
      });
      await assertNoSignOrPose("loss right after context restore");
      await finishHeldRound(page);
      const settledLoss = await page.locator("canvas").screenshot();
      for (const [phase, png] of [
        ["loss before", lossReport.before],
        ["loss first restored frame", lossReport.after],
      ] as const) {
        const check = await inspectQuietFrameAgainstSettled(
          png,
          settledLoss,
          winOutlines,
          reelCells,
          hudTop,
          figureBox,
        );
        expect(
          check,
          `${phase}: losing round must show no box, glow, sheet, or special sign`,
        ).toEqual({
          outsideDiff: 0,
          insideCoreDiff: 0,
          outlineChanged: 0,
          outlineDarkened: 0,
          outlineHighlight: 0,
        });
      }
      expect(
        await page.evaluate(() => ({
          celebrates: window.__ctxGame!.model.read("settled.celebrates"),
          win: window.__ctxGame!.model.read("shown.win"),
          balance: window.__ctxGame!.model.read("shown.balance"),
        })),
      ).toEqual({ celebrates: false, win: "0", balance: "99900" });

      // 2. Return equal to bet (line-win = €1.00 on €1.00 bet): quiet plain box only,
      // no gilded box, no glow, no dark sheet, no special sign, before and after restore.
      const evenReport = await verifyContextLossAt(page, {
        name: "return equal to bet during plain box",
        reach: async (p) => {
          await startRound(p);
          await advanceUntilReelsRest(p);
          await p.clock.runFor(200);
          await assertNoSignOrPose("1x bet before context loss");
        },
      });
      await assertNoSignOrPose("1x bet right after context restore");
      // 160 ms later (still within the 600 ms plain box), nothing pulses or animates.
      await page.clock.runFor(160);
      const evenAfter160 = await page.locator("canvas").screenshot();
      await finishHeldRound(page);
      const settledEven = await page.locator("canvas").screenshot();

      expect(
        await countDiffOutsideBox(evenReport.after, evenAfter160, {
          x0: 0,
          y0: hudTop,
          x1: compactLand.width,
          y1: compactLand.height,
        }),
        "1x bet plain box must stay completely still (aside from breathing figure)",
      ).toBeLessThanOrEqual(
        // Only the 1% breathing figure (`piece-gardener`) may change above the HUD.
        Math.ceil(
          (figureBox.x1 - figureBox.x0 + 4) * (figureBox.y1 - figureBox.y0 + 4),
        ),
      );

      for (const [phase, png] of [
        ["1x bet before", evenReport.before],
        ["1x bet first restored frame", evenReport.after],
      ] as const) {
        const check = await inspectQuietFrameAgainstSettled(
          png,
          settledEven,
          winOutlines,
          reelCells,
          hudTop,
          figureBox,
        );
        expect(
          check.outsideDiff,
          `${phase}: no dark sheet, special sign, or pose outside win-outlines`,
        ).toBe(0);
        expect(
          check.insideCoreDiff,
          `${phase}: no glow or gilded bevel inside winning cells`,
        ).toBe(0);
        expect(
          check.outlineChanged,
          `${phase}: plain box outline must be visible on 1x bet return`,
        ).toBeGreaterThan(20);
        expect(
          check.outlineDarkened,
          `${phase}: no gilded drop shadow or dark outer edge`,
        ).toBe(0);
        expect(
          check.outlineHighlight,
          `${phase}: no gilded cream-white bevel or running-light highlight`,
        ).toBe(0);
      }

      // Use Sample Six's own manifest sound table so special-win (620 ms) and any other
      // non-spin/button sound are recognized and rejected.
      const played = await soundsInOrder(page, s6Sounds);
      const allowedNonCelebratory = new Set([
        "button-click",
        "reel-spin",
        "reel-stop",
      ]);
      expect(
        played.filter((s) => !allowedNonCelebratory.has(s)),
        `no celebratory sound may play on a loss or <= bet return (played: ${played.join(", ")})`,
      ).toEqual([]);
      expect(
        await page.evaluate(() => ({
          celebrates: window.__ctxGame!.model.read("settled.celebrates"),
          win: window.__ctxGame!.model.read("shown.win"),
          balance: window.__ctxGame!.model.read("shown.balance"),
        })),
      ).toEqual({ celebrates: false, win: "100", balance: "99900" });

      // Next spin starts and settles cleanly.
      await startRound(page);
      await finishHeldRound(page);
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
    }
  });

  test("pictures outside prepareGpu (changing words, un-prepared drawing, ready digits, and masked layer) all come back past unit 16", async ({
    page,
  }) => {
    const watcher = watchContextLossErrors(page);
    try {
      await page.setViewportSize({ width: 400, height: 225 });
      await installContextLossProbe(page);
      await page.goto("/e2e/pages/stage.html");
      await expect(page).toHaveTitle("Ready");

      // Attach 18 distinct un-preloaded stamps + changing Text + ready digits + masked reels
      // so a single draw call exceeds 16 real texture units with textures outside prepareGpu().
      await page.evaluate(() => {
        const { system } = window.stage;
        const table = system.element({ scene: "first", element: "table" });
        const drawing = table.attachDrawing();
        const shapes = Array.from({ length: 18 }, (_, i) => ({
          shape: "rectangle" as const,
          x: 20 + (i % 9) * 165,
          y: 20 + Math.floor(i / 9) * 110,
          width: 140,
          height: 84,
          corner: 12,
          fill: `hsl(${i * 19}, 70%, 45%)`,
          line: "#ffffff",
          lineWidth: 2,
          opacity: 1,
        }));
        drawing.draw(shapes);

        const words = system
          .element({ scene: "first", element: "balance-value" })
          .attachText({ size: 42, color: "#ffffff" });
        words.write("Changed 42");

        const digits = system
          .element({ scene: "first", element: "win-value" })
          .attachText({ size: 42, color: "#ffd34d", digits: true });
        digits.prepare?.("€1,234,567.89", "en");
        digits.write("€88.50");

        const cells = system.element({ scene: "first", element: "reel-cells" });
        const top = cells.grid.cells[0]?.[0];
        if (top) {
          cells
            .reel(0)
            .attachDrawing()
            .draw([
              {
                shape: "rectangle",
                x: top.x + 8,
                y: top.y + 8,
                width: top.width - 16,
                height: top.height - 16,
                corner: 10,
                fill: "#33cc88",
              },
            ]);
        }
        window.stage.draw();
      });

      await loseAndRestoreAtMoment(page, {
        minRealTexturesInDraw: 17,
      });
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
    }
  });

  test("page around a game (borders, corner elements, open info window, and second-look borders) survives graphics context loss", async ({
    page,
  }) => {
    const watcher = watchContextLossErrors(page);
    const pageDir = await mkdtemp(join(workerTemp, "s6-page-"));
    try {
      const s6PageFolder = await copyGame(pageDir, "sample-six");
      await shortStops(s6PageFolder);
      await copyFile(
        fileURLToPath(
          new URL(
            "../../../../libs/mechanaria/games/sample-six/page.json",
            import.meta.url,
          ),
        ),
        join(s6PageFolder, "page.json"),
      );
      await startGameServer(s6PageFolder, "feature,loss");
      const url = await clientUrl(s6PageFolder, "s6-page-ctx");
      await page.clock.install();
      await installContextLossProbe(page);
      await page.setViewportSize({ width: 480, height: 220 });
      const ready = session(page);
      await page.goto(url);
      await ready;
      await page.clock.runFor(4000);
      await expect(page.locator(".sl")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
      await holdTime(page);
      await drawLess(page);
      await exposeGame(page);

      // Open the info window, wait for its ease-in transition to settle, and verify context loss keeps borders, chrome, and dialog intact.
      await page.locator("#ds-info-btn").click();
      await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
      await expect
        .poll(() =>
          page.locator("#ds-info-pop.ds-open").evaluate((el) => {
            const style = getComputedStyle(el);
            return (
              style.opacity === "1" &&
              (style.transform === "none" ||
                style.transform === "matrix(1, 0, 0, 1, 0, 0)")
            );
          }),
        )
        .toBe(true);
      await loseAndRestoreAtMoment(page);
      await expect(page.locator("#ds-bg")).toBeVisible();
      await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
      await expect(page.locator(".sb-credit")).toBeVisible();
      await page.keyboard.press("Escape");
      await page.clock.runFor(200);
      await expect(page.locator("#ds-info-pop")).toBeHidden();
      await page.locator("#ds-info-btn").evaluate((el) => el.blur());

      // Context loss during a special win with second-look borders settled recovers cleanly.
      await startRound(page);
      for (let i = 0; i < 30; i += 1) {
        if (
          (await page
            .locator('#ds-bg .ds-bg-layer[data-look="second"].ds-bg-active')
            .count()) === 1
        ) {
          break;
        }
        await page.clock.runFor(250);
      }
      await expect(
        page.locator('#ds-bg .ds-bg-layer[data-look="second"].ds-bg-active'),
      ).toHaveCount(1);
      // Wait for the CSS opacity ease-in of the second-look border to finish before exact pixel comparison.
      await expect
        .poll(() =>
          page
            .locator('#ds-bg .ds-bg-layer[data-look="second"].ds-bg-active')
            .evaluate((el) => getComputedStyle(el).opacity),
        )
        .toBe("1");
      await loseAndRestoreAtMoment(page);
      await expect(
        page.locator('#ds-bg .ds-bg-layer[data-look="second"].ds-bg-active'),
      ).toHaveCount(1);

      await finishHeldRound(page);
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
      await rm(pageDir, { recursive: true, force: true });
    }
  });
});
