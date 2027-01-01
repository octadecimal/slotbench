import { execFile } from "node:child_process";
import { createServer as createHttpServer, type Server } from "node:http";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import { BuiltScene } from "@slotbench/scene";
import {
  checkRecordedRound,
  checkRoundAnswer,
  type RecordedRound,
} from "mechanaria-engine-core/wire";
import {
  fitScene,
  readScene,
  type SceneElement,
} from "mechanaria-engine-frontend/scene";
import sharp from "sharp";
import { createServer as vite } from "vite";
import {
  copyGame,
  session,
  shortStops,
  withoutTallMovement,
} from "./game-folder.ts";
import {
  installContextLossProbe,
  loseAndRestoreAtMoment,
  watchContextLossErrors,
} from "./context-loss.ts";
import { holdTime } from "./time.ts";
import { createServer, freePort } from "./server.ts";

declare global {
  interface Window {
    __fallingSixGame?: {
      readonly model: {
        read(field: string): unknown;
      };
    };
    __readStandaloneModel?: (field: string) => unknown;
    __standaloneTexts?: () => readonly string[];
  }
}

const clientRoot = fileURLToPath(new URL("../", import.meta.url));
test.use({ viewport: { width: 800, height: 450 } });
const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);
const fallingSixDir = fileURLToPath(
  new URL("../../../../libs/mechanaria/games/falling-six", import.meta.url),
);

const mimeTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".png": "image/png",
  ".webp": "image/webp",
  ".wav": "audio/wav",
};

let workerViteCache: string;
let temp: string;
let serverPort: string;
let server: ReturnType<typeof createServer>;

test.beforeAll(async ({ browserName }, info) => {
  void browserName;
  workerViteCache = await mkdtemp(
    join(tmpdir(), `mechanaria-falling-vite-w${info.workerIndex}-`),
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
  temp = await mkdtemp(join(tmpdir(), "mechanaria-falling-"));
});

test.afterEach(async () => {
  await server.end();
  await rm(temp, { recursive: true, force: true });
});

async function serveStatic(dir: string): Promise<{
  readonly url: string;
  readonly stop: () => Promise<void>;
}> {
  const root = resolve(dir);
  const httpServer: Server = createHttpServer((req, res) => {
    const raw = (req.url ?? "/").split("?", 1)[0] ?? "/";
    const rel = raw === "/" ? "index.html" : raw.replace(/^\/+/, "");
    const target = resolve(root, rel);
    if (!target.startsWith(root)) {
      res.statusCode = 403;
      res.end();
      return;
    }
    readFile(target)
      .then((bytes) => {
        res.writeHead(200, {
          "content-type":
            mimeTypes[extname(target)] ?? "application/octet-stream",
        });
        res.end(bytes);
      })
      .catch(() => {
        res.statusCode = 404;
        res.end();
      });
  });
  await new Promise<void>((res) => httpServer.listen(0, "127.0.0.1", res));
  const addr = httpServer.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}/`,
    async stop() {
      httpServer.closeAllConnections();
      await new Promise<void>((res) => httpServer.close(() => res()));
    },
  };
}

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
    return dev;
  } finally {
    if (previous === undefined) delete process.env.MECHANARIA_GAME;
    else process.env.MECHANARIA_GAME = previous;
    if (previousPort === undefined) delete process.env.MECHANARIA_SERVER_PORT;
    else process.env.MECHANARIA_SERVER_PORT = previousPort;
  }
}

async function openAndExpose(page: Page, url: string) {
  const errors: string[] = [];
  const failed: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("requestfailed", (req) => failed.push(req.url()));

  const ready = session(page);
  await page.goto(url);
  await ready;
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await page.addScriptTag({
    type: "module",
    content:
      'import { game } from "/src/index.ts"; window.__fallingSixGame = game;',
  });
  await page.waitForFunction(() => window.__fallingSixGame !== undefined);
  return { errors, failed };
}

function lastGridOf(round: RecordedRound): (string | null)[][] {
  let grid: (string | null)[][] = [];
  for (const e of round.events) {
    if (e.payload.kind === "grid-revealed") grid = e.payload.columns;
    else if (e.payload.kind === "grid-transformed") grid = e.payload.after;
  }
  return grid;
}

async function readRoundFile(
  folder: string,
  name: string,
): Promise<RecordedRound> {
  const raw = JSON.parse(
    await readFile(join(folder, "math/rounds", `${name}.json`), "utf8"),
  ) as unknown;
  const checked = checkRecordedRound(raw);
  if (!checked.ok) throw new Error(`Invalid round ${name}`);
  return checked.value;
}

function clipForElement(
  scene: ReturnType<typeof readScene>,
  width: number,
  height: number,
  id: string,
) {
  const layout = (height > width && scene.portrait) || scene;
  const fit = fitScene({ width, height }, layout.size, layout.safeArea);
  const toScreen = (sx: number, sy: number) => ({
    x: fit.x + sx * fit.scale,
    y: fit.y + sy * fit.scale,
  });
  if (id === "reel-cells") {
    // The cells as this layout draws them, which its placements move and size.
    const corners = layout.cells.flatMap(({ size, transform }) => {
      const { a, b, c, d, tx, ty } = transform;
      return [
        toScreen(tx, ty),
        toScreen(
          a * size.width + c * size.height + tx,
          b * size.width + d * size.height + ty,
        ),
      ];
    });
    const x = Math.max(0, Math.floor(Math.min(...corners.map((p) => p.x))));
    const y = Math.max(0, Math.floor(Math.min(...corners.map((p) => p.y))));
    return {
      x,
      y,
      width: Math.ceil(Math.max(...corners.map((p) => p.x))) - x,
      height: Math.ceil(Math.max(...corners.map((p) => p.y))) - y,
    };
  }
  const findEl = (list: readonly SceneElement[]): SceneElement | undefined => {
    for (const el of list) {
      if (el.id === id) return el;
      const found = findEl(el.children);
      if (found) return found;
    }
    return undefined;
  };
  const collectIds = (el: SceneElement, out: string[]) => {
    out.push(el.id);
    for (const child of el.children) collectIds(child, out);
  };
  const el = findEl(layout.elements);
  if (!el) throw new Error(`Missing scene element ${id}`);
  const ids: string[] = [];
  collectIds(el, ids);
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const sid of ids) {
    const sp = layout.elementSprites.get(sid);
    if (!sp) continue;
    const { a, b, c, d, tx, ty } = sp.transform;
    for (const [px, py] of [
      [0, 0],
      [sp.size.width, 0],
      [sp.size.width, sp.size.height],
      [0, sp.size.height],
    ] as const) {
      const p = toScreen(a * px + c * py + tx, b * px + d * py + ty);
      if (p.x < left) left = p.x;
      if (p.y < top) top = p.y;
      if (p.x > right) right = p.x;
      if (p.y > bottom) bottom = p.y;
    }
  }
  const x = Math.max(0, Math.floor(left));
  const y = Math.max(0, Math.floor(top));
  return {
    x,
    y,
    width: Math.max(4, Math.ceil(right) - x),
    height: Math.max(4, Math.ceil(bottom) - y),
  };
}

test("plays cascading rounds (big-win, just-the-bet) and settles on the last grid after reload in the middle of the falls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 360 });
  const folder = await copyGame(temp, "falling-six");
  await shortStops(folder);
  const gamePath = join(folder, "game.json");
  const gameDoc = JSON.parse(await readFile(gamePath, "utf8")) as {
    frontend?: {
      children?: {
        winPresentation?: { settings?: Record<string, unknown> };
      };
    };
  };
  if (gameDoc.frontend?.children?.winPresentation?.settings) {
    gameDoc.frontend.children.winPresentation.settings["timeForEachWin"] = 120;
    gameDoc.frontend.children.winPresentation.settings["highlight.maxTime"] =
      240;
    await writeFile(gamePath, JSON.stringify(gameDoc, null, 2));
  }
  const bigWin = await readRoundFile(folder, "big-win");
  const justTheBet = await readRoundFile(folder, "just-the-bet");
  const fallIndices = bigWin.events
    .map((e, idx) => (e.payload.kind === "grid-transformed" ? idx : -1))
    .filter((idx) => idx >= 0);
  expect(fallIndices.length).toBeGreaterThanOrEqual(4);
  const midFallIdx = fallIndices[1]!; // second fall — strictly in the middle of the cascades
  const endIdx = bigWin.events.length - 1;

  await server.start({ game: folder, rounds: "big-win,just-the-bet" });
  const dev = await startClient(folder);
  try {
    const address = dev.resolvedUrls?.local[0];
    if (!address) throw new Error("No client URL");
    const { errors, failed } = await openAndExpose(page, address);

    // 1. Start big-win and wait until the round is strictly in the middle of its falls (second fall).
    await page.keyboard.press("Space");
    await page.waitForFunction(
      ([minCursor, maxCursor]) => {
        const m = window.__fallingSixGame?.model;
        if (!m) return false;
        const cursor = Number(m.read("round.cursor"));
        return (
          m.read("lifecycle") === "presenting" &&
          cursor >= minCursor! &&
          cursor < maxCursor!
        );
      },
      [midFallIdx, endIdx],
    );
    const midRound = await page.evaluate(() => {
      const m = window.__fallingSixGame!.model;
      return {
        cursor: Number(m.read("round.cursor")),
        shownWin: m.read("shown.win"),
        settledWin: m.read("settled.win"),
        celebratesDuringFalls: m.read("settled.celebrates"),
      };
    });
    expect(midRound.cursor).toBeGreaterThanOrEqual(midFallIdx);
    expect(midRound.cursor).toBeLessThan(endIdx);
    expect(midRound.shownWin).not.toBe(midRound.settledWin);
    expect(midRound.celebratesDuringFalls).toBe(false);

    // Reload right in the middle of the falls and confirm settlement on the last grid & full total.
    await page.reload();
    await expect(page.getByRole("progressbar")).toHaveCount(0);
    await page.addScriptTag({
      type: "module",
      content:
        'import { game } from "/src/index.ts"; window.__fallingSixGame = game;',
    });
    await page.waitForFunction(
      () => window.__fallingSixGame?.model.read("lifecycle") === "idle",
    );
    const settledAfterReload = await page.evaluate(() => {
      const m = window.__fallingSixGame!.model;
      return {
        grid: m.read("shown.grid"),
        celebrates: m.read("settled.celebrates"),
        aboveBet: m.read("settled.aboveBet"),
        shownWin: m.read("shown.win"),
        settledWin: m.read("settled.win"),
      };
    });
    expect(settledAfterReload.grid).toEqual(lastGridOf(bigWin));
    expect(settledAfterReload.celebrates).toBe(true);
    expect(settledAfterReload.aboveBet).toBe(true);
    expect(settledAfterReload.shownWin).toBe("800");
    expect(settledAfterReload.settledWin).toBe("800");

    // 2. Play just-the-bet: never celebrates, aboveBet is false, settles on last grid and exact bet.
    await page.keyboard.press("Space");
    await page.waitForFunction(
      () => window.__fallingSixGame?.model.read("lifecycle") === "idle",
    );
    const settledJustBet = await page.evaluate(() => {
      const m = window.__fallingSixGame!.model;
      return {
        grid: m.read("shown.grid"),
        celebrates: m.read("settled.celebrates"),
        aboveBet: m.read("settled.aboveBet"),
        shownWin: m.read("shown.win"),
      };
    });
    expect(settledJustBet.grid).toEqual(lastGridOf(justTheBet));
    expect(settledJustBet.celebrates).toBe(false);
    expect(settledJustBet.aboveBet).toBe(false);
    expect(settledJustBet.shownWin).toBe("100");

    expect(errors).toEqual([]);
    expect(failed).toEqual([]);
  } finally {
    await dev.close();
  }
});

for (const mode of ["with page.json", "without page.json"] as const) {
  test(`shows failure with Try again and recovers when cascade-rules cannot be loaded (${mode})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 640, height: 360 });
    const folder = await copyGame(temp, "falling-six");
    if (mode === "with page.json") {
      await copyFile(
        join(fallingSixDir, "page.json"),
        join(folder, "page.json"),
      );
    }
    await server.start({ game: folder, rounds: "one-win" });
    const dev = await startClient(folder);
    try {
      const address = dev.resolvedUrls?.local[0];
      if (!address) throw new Error("No client URL");

      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(String(error)));

      const blockPattern = "**/cascade-rules*";
      await page.route(blockPattern, async (route) => {
        await route.fulfill({ status: 404, body: "missing" });
      });

      await page.goto(address);
      const alert = page.getByRole("alert");
      await expect(alert).toBeVisible({ timeout: 10_000 });
      const retry = page.getByRole("button", { name: "Try again" });
      await expect(retry).toBeVisible({ timeout: 5_000 });
      expect(pageErrors).toEqual([]);

      // Unblock cascade-rules, click "Try again", and confirm the game starts cleanly.
      await page.unroute(blockPattern);
      const ready = session(page);
      await retry.click();
      await ready;
      await expect(page.getByRole("progressbar")).toHaveCount(0);
      await expect(page.getByRole("alert")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
      expect(pageErrors).toEqual([]);
    } finally {
      await dev.close();
    }
  });
}

test.describe("standalone falling-six", () => {
  let standaloneOut: string;

  test.beforeAll(async ({ browserName }, info) => {
    void browserName;
    standaloneOut = await mkdtemp(
      join(tmpdir(), `mechanaria-falling-standalone-w${info.workerIndex}-`),
    );
    await promisify(execFile)(
      process.execPath,
      [join(clientRoot, "build-game.mjs"), "--standalone"],
      {
        cwd: clientRoot,
        env: {
          ...process.env,
          NX_DAEMON: "false",
          MECHANARIA_GAME: fallingSixDir,
          MECHANARIA_OUT: standaloneOut,
        },
      },
    );
  });

  test.afterAll(async () => {
    if (standaloneOut) {
      await rm(standaloneOut, { recursive: true, force: true });
    }
  });

  test("plays falling-six standalone without a server and shows the last grid and amount", async ({
    browser,
  }) => {
    const bigWin = await readRoundFile(fallingSixDir, "big-win");
    const scene = readScene(
      JSON.parse(
        await readFile(join(fallingSixDir, "scene/scene.json"), "utf8"),
      ) as unknown,
    );
    const gridClip = clipForElement(scene, 640, 360, "reel-cells");
    const winClip = clipForElement(scene, 640, 360, "win-readout");
    const balanceClip = clipForElement(scene, 640, 360, "balance-readout");

    const staticServer = await serveStatic(standaloneOut);
    const context = await browser.newContext({
      viewport: { width: 640, height: 360 },
    });
    const page = await context.newPage();
    try {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(msg.text());
      });
      await page.route("**/assets/page-host*.js", async (route) => {
        const response = await route.fetch();
        const body = await response.text();
        const patched = body
          .replace(
            /([A-Za-z_$][\w$]*)\.subscribe\(\[["'`]lifecycle["'`]\]/,
            '(window.__readStandaloneModel=(f)=>$1.read(f),$1).subscribe(["lifecycle"]',
          )
          .replace(
            /texts:\(\)=>([A-Za-z_$][\w$]*)\.texts\(\)/,
            "texts:(window.__standaloneTexts=()=>$1.texts(),()=>$1.texts())",
          );
        expect(patched).toContain("__readStandaloneModel");
        expect(patched).toContain("__standaloneTexts");
        await route.fulfill({ response, body: patched });
      });

      await page.goto(staticServer.url);
      await expect(page.getByRole("progressbar")).toHaveCount(0);
      const bigWinBtn = page.getByRole("button", { name: "Big win" });
      await expect(bigWinBtn).toBeEnabled();

      const restGridPng = await page.screenshot({ clip: gridClip });
      const restWinPng = await page.screenshot({ clip: winClip });
      const restBalancePng = await page.screenshot({ clip: balanceClip });

      await bigWinBtn.click();
      await expect(bigWinBtn).toBeDisabled();
      // A Space that comes too soon skips nothing. Chromium leaves the keys on a button that
      // was just turned off until a later frame, and the page keeps a button's Space for the
      // button. Only a round that is on screen can be skipped. A round that plays out instead
      // is still fading its win out when the button is back.
      await expect(bigWinBtn).not.toBeFocused();
      await page.waitForFunction(
        () => window.__readStandaloneModel?.("lifecycle") === "presenting",
      );
      // Skip straight to the end of the cascading big-win so the standalone test stays fast on CI.
      await page.keyboard.press("Space");
      await expect(bigWinBtn).toBeEnabled({ timeout: 30_000 });

      // Verify exact rendered win and balance text and live model values on the standalone page.
      const shownAfterWin = await page.evaluate(() => ({
        texts: window.__standaloneTexts?.() ?? [],
        shownWin: window.__readStandaloneModel?.("shown.win"),
        settledWin: window.__readStandaloneModel?.("settled.win"),
        shownBalance: window.__readStandaloneModel?.("shown.balance"),
        shownGrid: window.__readStandaloneModel?.("shown.grid"),
      }));
      expect(shownAfterWin.shownWin).toBe("800");
      expect(shownAfterWin.settledWin).toBe("800");
      expect(shownAfterWin.shownBalance).toBe("100700");
      expect(shownAfterWin.shownGrid).toEqual(lastGridOf(bigWin));
      expect(shownAfterWin.texts).toContain("€8.00");
      expect(shownAfterWin.texts).toContain("€1,007.00");

      // Verify stored standalone session settled on big-win's last grid and exact amount (100000 - 100 + 800 = 100700).
      const stored = await page.evaluate(() => {
        const key = Object.keys(sessionStorage).find((k) =>
          k.startsWith("mechanaria:standalone:"),
        );
        const raw = key ? sessionStorage.getItem(key) : null;
        return raw
          ? (JSON.parse(raw) as { balance: string; lastRound: unknown })
          : null;
      });
      expect(stored).not.toBeNull();
      expect(stored!.balance).toBe("100700");
      const checkedAnswer = checkRoundAnswer(stored!.lastRound);
      expect(checkedAnswer.ok).toBe(true);
      if (checkedAnswer.ok && checkedAnswer.value.outcome === "settled") {
        expect(checkedAnswer.value.round.total).toBe(bigWin.total);
        expect(lastGridOf(checkedAnswer.value.round)).toEqual(
          lastGridOf(bigWin),
        );
      }

      // Skip cuts particles and settles the resting grid immediately.
      const afterGridPng = await page.screenshot({ clip: gridClip });
      const afterWinPng = await page.screenshot({ clip: winClip });
      const afterBalancePng = await page.screenshot({ clip: balanceClip });
      expect(Buffer.compare(afterGridPng, restGridPng)).not.toBe(0);
      expect(Buffer.compare(afterWinPng, restWinPng)).not.toBe(0);
      expect(Buffer.compare(afterBalancePng, restBalancePng)).not.toBe(0);

      await page.reload();
      await expect(page.getByRole("progressbar")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Big win" })).toBeEnabled();
      const shownAfterReload = await page.evaluate(() => ({
        texts: window.__standaloneTexts?.() ?? [],
        shownWin: window.__readStandaloneModel?.("shown.win"),
        shownBalance: window.__readStandaloneModel?.("shown.balance"),
        shownGrid: window.__readStandaloneModel?.("shown.grid"),
      }));
      expect(shownAfterReload.shownWin).toBe("800");
      expect(shownAfterReload.shownBalance).toBe("100700");
      expect(shownAfterReload.shownGrid).toEqual(lastGridOf(bigWin));
      expect(shownAfterReload.texts).toContain("€8.00");
      expect(shownAfterReload.texts).toContain("€1,007.00");
      const reloadedGridPng = await page.screenshot({ clip: gridClip });
      const reloadedBalancePng = await page.screenshot({ clip: balanceClip });
      expect(Buffer.compare(reloadedGridPng, afterGridPng)).toBe(0);
      expect(Buffer.compare(reloadedBalancePng, afterBalancePng)).toBe(0);

      expect(errors).toEqual([]);
    } finally {
      await context.close();
      await staticServer.stop();
    }
  });
});

/** The pixels of each of the five reels, side by side in the picture. */
async function reelPixels(png: Buffer) {
  const { data, info } = await sharp(png)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const width = Math.floor(info.width / 5);
  return Array.from({ length: 5 }, (_, reel) => {
    const left = Math.round((reel * info.width) / 5);
    const pixels: number[][] = [];
    for (let y = 0; y < info.height; y++) {
      // Without the edges, where a reel meets the next.
      for (let x = 2; x < width - 2; x++) {
        const at = (y * info.width + left + x) * info.channels;
        pixels.push([data[at]!, data[at + 1]!, data[at + 2]!]);
      }
    }
    return pixels;
  });
}

/**
 * For each reel, whether the dark blue of the tall picture fills much of it. It is about
 * half of a reel that stands under one, at every moment of its loop, and next to nothing
 * of a reel with separate symbols.
 */
async function reelsUnderTallPicture(png: Buffer): Promise<boolean[]> {
  return (await reelPixels(png)).map((pixels) => {
    const blue = pixels.filter((pixel) =>
      [36, 66, 79].every((value, i) => Math.abs(pixel[i]! - value) <= 20),
    );
    return blue.length > pixels.length / 4;
  });
}

/** In which share of their pixels two reels differ clearly. */
function apart(a: readonly number[][], b: readonly number[][]): number {
  const differ = a.filter((pixel, at) =>
    pixel.some((value, i) => Math.abs(value - b[at]![i]!) > 60),
  );
  return differ.length / a.length;
}

/**
 * For each of the fifteen places of the reels, how much of it is not the bare reel, whose
 * color is `bare`. An empty place, and a black picture, give nothing.
 */
async function drawnInPlaces(png: Buffer, bare?: readonly number[]) {
  const { data, info } = await sharp(png)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixel = (x: number, y: number) => {
    const at = (y * info.width + x) * info.channels;
    return [data[at]!, data[at + 1]!, data[at + 2]!];
  };
  /** The color that most of the reels have, if none is given. */
  const mostCommon = () => {
    const counts = new Map<string, number>();
    for (let y = 0; y < info.height; y += 2) {
      for (let x = 0; x < info.width; x += 2) {
        const key = pixel(x, y).join();
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    const [key] = [...counts].sort((a, b) => b[1] - a[1])[0]!;
    return key.split(",").map(Number);
  };
  const color = bare ?? mostCommon();
  const [width, height] = [info.width / 5, info.height / 3];
  const places = Array.from({ length: 15 }, (_, place) => {
    // The middle of the place, away from the lines between the reels.
    const left = Math.round(((place % 5) + 0.2) * width);
    const top = Math.round((Math.floor(place / 5) + 0.2) * height);
    let all = 0;
    let drawn = 0;
    for (let y = top; y < top + 0.6 * height; y++) {
      for (let x = left; x < left + 0.6 * width; x++) {
        all += 1;
        if (pixel(x, y).some((value, i) => Math.abs(value - color[i]!) > 12)) {
          drawn += 1;
        }
      }
    }
    return drawn / all;
  });
  return { places, color };
}

/** Builds the page of the game in `gameDir` that needs no server. */
async function buildStandalone(gameDir: string, out: string) {
  await promisify(execFile)(
    process.execPath,
    [join(clientRoot, "build-game.mjs"), "--standalone"],
    {
      cwd: clientRoot,
      env: {
        ...process.env,
        NX_DAEMON: "false",
        MECHANARIA_GAME: gameDir,
        MECHANARIA_OUT: out,
      },
    },
  );
}

/** A copy of Opening Six in `copies`, with the recorded rounds as buttons of its page. */
async function copyOpeningSix(copies: string) {
  const gameDir = await copyGame(copies, "opening-six");
  await copyFile(join(openingSixDir, "page.json"), join(gameDir, "page.json"));
  return gameDir;
}

const openingSixDir = fileURLToPath(
  new URL("../../../../libs/mechanaria/games/opening-six", import.meta.url),
);
const landscape = { width: 640, height: 360 };
const portrait = { width: 360, height: 640 };

/**
 * Opening Six as it is, and as a game without a made movement: its open reels then climb.
 * Each is played in the layouts and with the movement that `played` names.
 */
const openingSix = [
  { made: true, played: [{ size: landscape, still: false }] },
  {
    made: false,
    played: [
      { size: landscape, still: false },
      { size: portrait, still: false },
      { size: landscape, still: true },
    ],
  },
];

for (const { made, played } of openingSix)
  test.describe(`standalone opening-six ${made ? "with" : "without"} its made movement`, () => {
    let standaloneOut: string;
    let gameDir = openingSixDir;
    let copies: string | undefined;

    test.beforeAll(async ({ browserName }, info) => {
      void browserName;
      standaloneOut = await mkdtemp(
        join(tmpdir(), `mechanaria-opening-standalone-w${info.workerIndex}-`),
      );
      if (!made) {
        copies = await mkdtemp(join(tmpdir(), "mechanaria-opening-plain-"));
        gameDir = await copyOpeningSix(copies);
        await withoutTallMovement(gameDir);
      }
      await buildStandalone(gameDir, standaloneOut);
    });

    test.afterAll(async () => {
      if (standaloneOut) {
        await rm(standaloneOut, { recursive: true, force: true });
      }
      if (copies) await rm(copies, { recursive: true, force: true });
    });

    for (const { size, still } of played) {
      const where = size === portrait ? "in portrait" : "in landscape";
      const how = still ? " with less movement" : "";
      test(`plays a round with three open reels without a server ${where}${how}, also after rotating and a reload`, async ({
        browser,
      }) => {
        const bigWin = await readRoundFile(openingSixDir, "big-win");
        const win = String(
          (BigInt(bigWin.total) * 100n) / BigInt(bigWin.wager),
        );
        const staticServer = await serveStatic(standaloneOut);
        // On a narrow screen the rounds are in the info window, so a round starts wide.
        const context = await browser.newContext({
          viewport: landscape,
          reducedMotion: still ? "reduce" : "no-preference",
        });
        const page = await context.newPage();
        try {
          const errors: string[] = [];
          page.on("pageerror", (e) => errors.push(String(e)));
          page.on("requestfailed", (request) => errors.push(request.url()));
          page.on("console", (msg) => {
            if (msg.type() === "error") errors.push(msg.text());
          });
          await page.route("**/assets/page-host*.js", async (route) => {
            const response = await route.fetch();
            const body = (await response.text()).replace(
              /([A-Za-z_$][\w$]*)\.subscribe\(\[["'`]lifecycle["'`]\]/,
              '(window.__readStandaloneModel=(f)=>$1.read(f),$1).subscribe(["lifecycle"]',
            );
            expect(body).toContain("__readStandaloneModel");
            await route.fulfill({ response, body });
          });
          const shown = () =>
            page.evaluate(() => ({
              win: window.__readStandaloneModel?.("shown.win"),
              grid: window.__readStandaloneModel?.("shown.grid"),
            }));
          const ended = { win, grid: lastGridOf(bigWin) };
          expect(
            ended.grid.filter((reel) => reel.every((id) => id === "top")),
          ).toHaveLength(3);

          await page.goto(staticServer.url);
          await expect(page.getByRole("progressbar")).toHaveCount(0);
          const button = page.getByRole("button", { name: "3 open" });
          await button.click();
          await expect(button).toBeDisabled();
          await page.setViewportSize(portrait);
          // A press ends the round, so the test stays short.
          await page.keyboard.press("Space");
          await expect.poll(shown, { timeout: 15_000 }).toEqual(ended);
          await page.setViewportSize(size);
          if (size === landscape) await expect(button).toBeEnabled();
          expect(await shown()).toEqual(ended);

          await page.reload();
          await expect(page.getByRole("progressbar")).toHaveCount(0);
          if (size === landscape) await expect(button).toBeEnabled();
          await expect.poll(shown).toEqual(ended);
          // The loading screen covers the game until it fades.
          await expect(page.locator(".sl")).toHaveCount(0);
          // Each open reel stands as one tall picture, and no other reel does.
          const scene = readScene(
            JSON.parse(
              await readFile(join(openingSixDir, "scene/scene.json"), "utf8"),
            ) as unknown,
          );
          const reels = await page.screenshot({
            clip: clipForElement(scene, size.width, size.height, "reel-cells"),
          });
          expect(await reelsUnderTallPicture(reels)).toEqual(
            ended.grid.map((reel) => reel.every((id) => id === "top")),
          );
          expect(errors).toEqual([]);
        } finally {
          await context.close();
          await staticServer.stop();
        }
      });
    }

    /** The rounds that follow "3 open", each of which opens only one reel. */
    const after = made
      ? [
          { next: "1 open", file: "one-open", pays: true },
          { next: "No win", file: "loss-open", pays: false },
        ]
      : [];
    for (const { next, file, pays } of after) {
      test(`closes the open reels of the round before on an early press in "${next}", as a reload does`, async ({
        browser,
      }) => {
        const round = await readRoundFile(openingSixDir, file);
        expect(BigInt(round.total) > 0n).toBe(pays);
        const open = lastGridOf(round).map((reel) =>
          reel.every((id) => id === "top"),
        );
        expect(open.filter(Boolean)).toHaveLength(1);
        const scene = readScene(
          JSON.parse(
            await readFile(join(openingSixDir, "scene/scene.json"), "utf8"),
          ) as unknown,
        );
        const clip = clipForElement(
          scene,
          landscape.width,
          landscape.height,
          "reel-cells",
        );
        const staticServer = await serveStatic(standaloneOut);
        const context = await browser.newContext({ viewport: landscape });
        const page = await context.newPage();
        try {
          const errors: string[] = [];
          page.on("pageerror", (e) => errors.push(String(e)));
          const ready = async () => {
            await expect(page.getByRole("progressbar")).toHaveCount(0);
            await expect(
              page.getByRole("button", { name: next }),
            ).toBeEnabled();
            // The loading screen comes late, so this counts only after the button.
            await expect(page.locator(".sl")).toHaveCount(0);
          };
          // The time is held, so that each press comes while the reels still spin.
          await page.clock.install();
          await page.goto(staticServer.url);
          await ready();
          await holdTime(page);
          for (const name of ["3 open", next]) {
            const button = page.getByRole("button", { name });
            await button.click();
            await page.clock.runFor(320);
            await expect(button).toBeDisabled();
            await page.keyboard.press("Space");
            await expect
              .poll(async () => {
                await page.clock.runFor(100);
                return button.isEnabled();
              })
              .toBe(true);
          }
          const skipped = await reelsUnderTallPicture(
            await page.screenshot({ clip }),
          );
          await page.clock.resume();
          await page.reload();
          await ready();
          await expect
            .poll(async () =>
              reelsUnderTallPicture(await page.screenshot({ clip })),
            )
            .toEqual(open);
          expect(skipped).toEqual(open);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
          await staticServer.stop();
        }
      });
    }

    if (!made) return;
    for (const size of [landscape, portrait]) {
      const where = size === portrait ? "in portrait" : "in landscape";
      test(`leaves no place of the reels empty in any picture of an opening ${where}`, async ({
        browser,
      }) => {
        const scene = readScene(
          JSON.parse(
            await readFile(join(openingSixDir, "scene/scene.json"), "utf8"),
          ) as unknown,
        );
        // Smaller than the other tests: it takes a picture for each of the page's.
        const shown =
          size === portrait
            ? { width: 270, height: 480 }
            : { width: 480, height: 270 };
        const clip = clipForElement(
          scene,
          shown.width,
          shown.height,
          "reel-cells",
        );
        const staticServer = await serveStatic(standaloneOut);
        // The rounds to pick are shown in landscape only.
        const context = await browser.newContext({ viewport: landscape });
        const page = await context.newPage();
        try {
          await page.clock.install();
          await page.goto(staticServer.url);
          const button = page.getByRole("button", { name: "3 open" });
          await expect(button).toBeEnabled();
          await expect(page.locator(".sl")).toHaveCount(0);
          await holdTime(page);
          await button.click();
          await expect(button).toBeDisabled();
          await page.setViewportSize(shown);
          await page.clock.runFor(100);
          // The reels have landed when the last one shows the same picture twice.
          const lastReel = {
            ...clip,
            x: clip.x + (clip.width / 5) * 4,
            width: clip.width / 5,
          };
          // It spins first: a reel that has not started yet looks landed too.
          const atStart = await page.screenshot({ clip: lastReel });
          await expect
            .poll(
              async () => {
                await page.clock.runFor(100);
                return (await page.screenshot({ clip: lastReel })).equals(
                  atStart,
                );
              },
              { intervals: [0], timeout: 20_000 },
            )
            .toBe(false);
          let last = await page.screenshot({ clip: lastReel });
          await expect
            .poll(
              async () => {
                await page.clock.runFor(100);
                const now = await page.screenshot({ clip: lastReel });
                const same = now.equals(last);
                last = now;
                return same;
              },
              { intervals: [0], timeout: 20_000 },
            )
            .toBe(true);
          // Every picture of the opening at 60 a second, until its loops run. A loop
          // starts 1,000 ms after its reel begins to open, so it looks on for 66
          // pictures after the first that shows a change, in the top row too.
          const empty: string[] = [];
          let color: readonly number[] | undefined;
          const landed = await page.screenshot({ clip });
          let png = landed;
          let began: number | undefined;
          for (
            let frame = 0;
            frame < 240 && (began === undefined || frame < began + 66);
            frame++
          ) {
            png = await page.screenshot({ clip });
            if (began === undefined && !png.equals(landed)) began = frame;
            const drawn = await drawnInPlaces(png, color);
            color = drawn.color;
            drawn.places.forEach((share, place) => {
              if (share < 0.08) empty.push(`picture ${frame}, place ${place}`);
            });
            await page.clock.runFor(frame % 3 === 2 ? 16 : 17);
          }
          expect(began).toBeDefined();
          expect(await reelsUnderTallPicture(png)).toEqual([
            false,
            true,
            true,
            true,
            false,
          ]);
          expect(empty).toEqual([]);
        } finally {
          await context.close();
          await staticServer.stop();
        }
      });
    }

    test("still shows an open reel that stands still after lost graphics and a rotation", async ({
      browser,
    }) => {
      const scene = readScene(
        JSON.parse(
          await readFile(join(openingSixDir, "scene/scene.json"), "utf8"),
        ) as unknown,
      );
      const open = [false, true, true, true, false];
      const under = async (page: Page) =>
        reelsUnderTallPicture(
          await page.screenshot({
            clip: clipForElement(
              scene,
              page.viewportSize()!.width,
              page.viewportSize()!.height,
              "reel-cells",
            ),
          }),
        );
      const staticServer = await serveStatic(standaloneOut);
      // Smaller than the other tests, so that losing and restoring takes less long.
      const wide = { width: 480, height: 270 };
      const high = { width: 270, height: 480 };
      // With less movement nothing asks for the open reels to be drawn again.
      const context = await browser.newContext({
        viewport: landscape,
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      try {
        const watched = watchContextLossErrors(page);
        await installContextLossProbe(page);
        await page.goto(staticServer.url);
        const button = page.getByRole("button", { name: "3 open" });
        await expect(button).toBeEnabled();
        await expect(page.locator(".sl")).toHaveCount(0);
        await button.click();
        await expect(button).toBeDisabled();
        // A press ends the round, so the test stays short.
        await page.keyboard.press("Space");
        await expect(button).toBeEnabled();
        // The buttons of the rounds are gone on a screen this small.
        await page.setViewportSize(wide);
        await expect.poll(() => under(page)).toEqual(open);
        // The light of the win is still fading. Wait until nothing changes.
        let last = await page.screenshot();
        await expect
          .poll(
            async () => {
              const now = await page.screenshot();
              const same = now.equals(last);
              last = now;
              return same;
            },
            { intervals: [500] },
          )
          .toBe(true);
        // It compares the picture before the loss with the one after.
        await loseAndRestoreAtMoment(page);
        for (const size of [high, wide]) {
          await page.setViewportSize(size);
          await expect.poll(() => under(page)).toEqual(open);
        }
        expect(watched.problems).toEqual([]);
      } finally {
        await context.close();
        await staticServer.stop();
      }
    });

    test("shows its three open reels alike through the whole loop after a reload", async ({
      browser,
    }) => {
      const scene = readScene(
        JSON.parse(
          await readFile(join(openingSixDir, "scene/scene.json"), "utf8"),
        ) as unknown,
      );
      const cells = clipForElement(
        scene,
        landscape.width,
        landscape.height,
        "reel-cells",
      );
      const staticServer = await serveStatic(standaloneOut);
      const context = await browser.newContext({ viewport: landscape });
      const page = await context.newPage();
      try {
        await page.clock.install();
        await page.goto(staticServer.url);
        const button = page.getByRole("button", { name: "3 open" });
        await expect(button).toBeEnabled();
        await button.click();
        await expect(button).toBeDisabled();
        // A press ends the round, so the test stays short.
        await page.keyboard.press("Space");
        await expect(button).toBeEnabled();
        await page.reload();
        await expect(button).toBeEnabled();
        await expect(page.locator(".sl")).toHaveCount(0);
        await holdTime(page);
        // The loop takes 1,400 ms.
        const wrong: string[] = [];
        // Reels that stand still would be alike too.
        let first: Awaited<ReturnType<typeof reelPixels>>[number] | undefined;
        let moved = false;
        for (let picture = 0; picture < 30; picture++) {
          const png = await page.screenshot({ clip: cells });
          const under = (await reelsUnderTallPicture(png)).map(Number).join("");
          const reels = await reelPixels(png);
          first ??= reels[1]!;
          moved ||= apart(first, reels[1]!) > 0;
          const differ = Math.max(
            apart(reels[1]!, reels[2]!),
            apart(reels[1]!, reels[3]!),
          );
          if (under !== "01110" || differ > 0.05) {
            wrong.push(`picture ${picture}: ${under}, apart ${differ}`);
          }
          await page.clock.runFor(50);
        }
        expect(wrong).toEqual([]);
        expect(moved).toBe(true);
      } finally {
        await context.close();
        await staticServer.stop();
      }
    });
  });

for (const rowScale of [undefined, 1.25, 0.8]) {
  test.describe(`standalone opening-six with a wave${rowScale ? ` and portrait row scale ${rowScale}` : ""}`, () => {
    let standaloneOut: string;
    let copies: string;
    let scene: ReturnType<typeof readScene>;

    test.beforeAll(async ({ browserName }, info) => {
      void browserName;
      standaloneOut = await mkdtemp(
        join(tmpdir(), `mechanaria-opening-wave-w${info.workerIndex}-`),
      );
      copies = await mkdtemp(join(tmpdir(), "mechanaria-opening-waving-"));
      const gameDir = await copyOpeningSix(copies);
      const sceneFile = join(gameDir, "scene", "scene.json");
      const doc = BuiltScene.parse(
        JSON.parse(await readFile(sceneFile, "utf8")),
      );
      if (rowScale !== undefined) {
        doc.layouts.portrait!.rowScale = rowScale;
        delete doc.grid.maskId;
        await writeFile(sceneFile, JSON.stringify(doc));
        if (rowScale === 0.8) await withoutTallMovement(gameDir);
      }
      scene = readScene(doc);
      const file = join(gameDir, "game.json");
      const game = JSON.parse(await readFile(file, "utf8")) as {
        frontend: {
          children: {
            reelSet: {
              settings: Record<string, unknown>;
              references: Record<string, unknown>;
            };
          };
        };
      };
      const { reelSet } = game.frontend.children;
      reelSet.references["symbols.waveFrom"] = {
        scene: "pocket-table",
        element: "piece-gardener",
      };
      // Slow enough that a test sees it between two reels.
      reelSet.settings["waveMs"] = 1_500;
      await writeFile(file, JSON.stringify(game));
      await buildStandalone(gameDir, standaloneOut);
    });

    test.afterAll(async () => {
      if (standaloneOut) {
        await rm(standaloneOut, { recursive: true, force: true });
      }
      if (copies) await rm(copies, { recursive: true, force: true });
    });

    test("keeps its open reels through a rotation in mid-wave, a second opening and lost graphics", async ({
      browser,
    }) => {
      const cells = clipForElement(
        scene,
        landscape.width,
        landscape.height,
        "reel-cells",
      );
      const open = [false, true, true, true, false];
      const staticServer = await serveStatic(standaloneOut);
      const context = await browser.newContext({ viewport: landscape });
      const page = await context.newPage();
      try {
        const watched = watchContextLossErrors(page);
        await installContextLossProbe(page);
        await page.clock.install();
        await page.goto(staticServer.url);
        const button = page.getByRole("button", { name: "3 open" });
        await expect(button).toBeEnabled();
        await expect(page.locator(".sl")).toHaveCount(0);
        await holdTime(page);
        const reel = (column: number) =>
          page.screenshot({
            clip: {
              ...cells,
              x: cells.x + (cells.width / 5) * column,
              width: cells.width / 5,
            },
          });
        /** Lets held time pass, a step at a time, until something is so. */
        const until = async (isSo: () => Promise<boolean>) => {
          await expect
            .poll(
              async () => {
                await page.clock.runFor(100);
                return isSo();
              },
              { intervals: [0], timeout: 20_000 },
            )
            .toBe(true);
        };
        const under = async () =>
          reelsUnderTallPicture(await page.screenshot({ clip: cells }));
        /** A press ends the round, so the test stays short. */
        const ended = async () => {
          await expect(button).not.toBeFocused();
          await page.keyboard.press("Space");
          await until(() => button.isEnabled());
          expect(await under()).toEqual(open);
        };

        // It spins first: a reel that has not started yet looks landed too.
        const atStart = await reel(4);
        await button.click();
        await expect(button).toBeDisabled();
        await until(async () => !(await reel(4)).equals(atStart));
        // It has landed when it shows the same picture twice.
        let last = await reel(4);
        let landed = false;
        await until(async () => {
          const now = await reel(4);
          landed = now.equals(last);
          last = now;
          return landed;
        });
        // The figure stands to the right, so the wave reaches the right-hand open reel
        // first. There it has arrived, and not yet at the left-hand one.
        const [far, near] = [await reel(1), await reel(3)];
        await until(async () => !(await reel(3)).equals(near));
        expect((await reel(1)).equals(far)).toBe(true);
        if (rowScale !== undefined) {
          await until(async () => (await under())[3] === true);
          expect((await under())[1]).toBe(false);
        }
        await page.setViewportSize(portrait);
        await page.clock.runFor(100);
        if (rowScale !== undefined) {
          const uprightCells = clipForElement(
            scene,
            portrait.width,
            portrait.height,
            "reel-cells",
          );
          const upright = await reelsUnderTallPicture(
            await page.screenshot({ clip: uprightCells }),
          );
          expect(upright[3], "the near reel stays open in portrait").toBe(true);
          expect(upright[1], "the wave has yet to reach the far reel").toBe(
            false,
          );
        }
        await page.setViewportSize(landscape);
        // The wave goes on to the other reels.
        await until(async () => (await under()).join() === open.join());
        await ended();

        // The same reels open again.
        const opened = await reel(1);
        await button.click();
        await expect(button).toBeDisabled();
        await until(async () => !(await reel(1)).equals(opened));
        await ended();
        if (rowScale !== undefined) {
          await page.setViewportSize(portrait);
          await page.clock.runFor(100);
        }
        await loseAndRestoreAtMoment(page);
        expect(watched.problems).toEqual([]);
      } finally {
        await context.close();
        await staticServer.stop();
      }
    });

    if (rowScale !== undefined) {
      test("presses to settle a single open reel after a turn and restores it on portrait reload", async ({
        browser,
      }) => {
        const round = await readRoundFile(openingSixDir, "one-open");
        const expected = lastGridOf(round).map((reel) =>
          reel.every((id) => id === "top"),
        );
        expect(expected.filter(Boolean)).toHaveLength(1);
        const cells = clipForElement(
          scene,
          portrait.width,
          portrait.height,
          "reel-cells",
        );
        const staticServer = await serveStatic(standaloneOut);
        const context = await browser.newContext({ viewport: landscape });
        const page = await context.newPage();
        const under = async () =>
          reelsUnderTallPicture(await page.screenshot({ clip: cells }));
        const one = page.getByRole("button", { name: "1 open" });
        try {
          await test.step(
            "Load the landscape game and hold its clock",
            async () => {
              await page.clock.install();
              await page.goto(staticServer.url);
              await expect(one).toBeEnabled();
              await expect(page.locator(".sl")).toHaveCount(0);
              await holdTime(page);
            },
            { timeout: 20_000 },
          );
          await test.step(
            "Start the single-open round in landscape",
            async () => {
              await one.click();
              await expect(one).toBeDisabled();
              await expect(one).not.toBeFocused();
            },
            { timeout: 20_000 },
          );
          await test.step(
            "Turn to portrait and settle with Space",
            async () => {
              await page.setViewportSize(portrait);
              await page.clock.runFor(320);
              await page.keyboard.press("Space");
              await page.clock.runFor(500);
              expect(await under()).toEqual(expected);
            },
            { timeout: 20_000 },
          );
          await test.step(
            "Reload in portrait and check the open reel",
            async () => {
              await page.clock.resume();
              await page.reload();
              await expect(
                page.getByRole("button", { name: "Spin" }),
              ).toBeEnabled();
              await expect(page.locator(".sl")).toHaveCount(0);
              expect(await under()).toEqual(expected);
            },
            { timeout: 20_000 },
          );
        } finally {
          await context.close();
          await staticServer.stop();
        }
      });
    }
  });
}
