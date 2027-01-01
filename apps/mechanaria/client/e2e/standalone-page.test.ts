import { execFile } from "node:child_process";
import { createServer as createHttpServer, type Server } from "node:http";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { settledOfRound } from "mechanaria-engine-core/engine";
import { toMinorUnits } from "mechanaria-engine-core/wire";
import {
  fitScene,
  readScene,
  type Scene,
  type SceneElement,
  type SceneLayout,
} from "mechanaria-engine-frontend/scene";
import sharp from "sharp";
import { listenToSpeakers, soundsInOrder } from "./speakers.ts";
import { drawLess, holdTime, settleClock } from "./time.ts";

const clientRoot = fileURLToPath(new URL("../", import.meta.url));
const sampleSixDir = fileURLToPath(
  new URL("../../../../libs/mechanaria/games/sample-six", import.meta.url),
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

async function runBuild(
  game: string,
  output: string,
  standalone: boolean,
): Promise<void> {
  await promisify(execFile)(
    process.execPath,
    [
      join(clientRoot, "build-game.mjs"),
      ...(standalone ? ["--standalone"] : []),
    ],
    {
      cwd: clientRoot,
      env: {
        ...process.env,
        MECHANARIA_GAME: game,
        MECHANARIA_OUT: output,
      },
    },
  );
}

async function listAllFiles(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(join(dir, prefix), {
    withFileTypes: true,
  })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await listAllFiles(dir, rel)));
    else out.push(rel);
  }
  return out.sort();
}

async function serveStatic(
  dir: string,
  overrides?: Readonly<Record<string, string | Buffer>>,
): Promise<{
  readonly url: string;
  readonly stop: () => Promise<void>;
}> {
  const root = resolve(dir);
  const server: Server = createHttpServer((req, res) => {
    const raw = (req.url ?? "/").split("?", 1)[0] ?? "/";
    const rel = raw === "/" ? "index.html" : raw.replace(/^\/+/, "");
    if (overrides && Object.hasOwn(overrides, rel)) {
      const value = overrides[rel]!;
      res.writeHead(200, {
        "content-type": mimeTypes[extname(rel)] ?? "application/octet-stream",
      });
      res.end(value);
      return;
    }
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
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}/`,
    async stop() {
      server.closeAllConnections();
      await new Promise<void>((res) => server.close(() => res()));
    },
  };
}

function findSceneElement(
  list: readonly SceneElement[],
  id: string,
): SceneElement | undefined {
  for (const el of list) {
    if (el.id === id) return el;
    const child = findSceneElement(el.children, id);
    if (child) return child;
  }
  return undefined;
}

function collectSpriteIds(el: SceneElement, out: string[]) {
  out.push(el.id);
  for (const c of el.children) collectSpriteIds(c, out);
}

function gameBoxesAt(sampleScene: Scene, vw: number, vh: number) {
  const layout: SceneLayout =
    vh > vw && sampleScene.portrait ? sampleScene.portrait : sampleScene;
  const fit = fitScene({ width: vw, height: vh }, layout.size);
  const toScreen = (x: number, y: number) => ({
    x: fit.x + x * fit.scale,
    y: fit.y + y * fit.scale,
  });
  const boxes: {
    id: string;
    left: number;
    top: number;
    right: number;
    bottom: number;
  }[] = [];
  const g = layout.grid.opening;
  const gTL = toScreen(g.x, g.y);
  const gBR = toScreen(g.x + g.width, g.y + g.height);
  boxes.push({
    id: "reel-cells",
    left: gTL.x,
    top: gTL.y,
    right: gBR.x,
    bottom: gBR.y,
  });
  for (const id of [
    "game-logo",
    "spin-button",
    "bet-minus",
    "bet-plus",
    "balance-readout",
    "bet-readout",
    "win-readout",
  ]) {
    const el = findSceneElement(layout.elements, id);
    if (!el) continue;
    const ids: string[] = [];
    collectSpriteIds(el, ids);
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const sid of ids) {
      const sp = layout.elementSprites.get(sid);
      if (!sp) continue;
      const { a, b, c, d, tx, ty } = sp.transform;
      const pts = [
        [0, 0],
        [sp.size.width, 0],
        [sp.size.width, sp.size.height],
        [0, sp.size.height],
      ] as const;
      for (const [px, py] of pts) {
        const sx = a * px + c * py + tx;
        const sy = b * px + d * py + ty;
        const p = toScreen(sx, sy);
        if (p.x < left) left = p.x;
        if (p.y < top) top = p.y;
        if (p.x > right) right = p.x;
        if (p.y > bottom) bottom = p.y;
      }
    }
    if (Number.isFinite(left)) {
      boxes.push({ id, left, top, right, bottom });
    }
  }
  return boxes;
}

async function assertNoBackdropFilterOverCanvas(page: Page, state: string) {
  const violations = await page.evaluate(() => {
    const bad: string[] = [];
    for (const el of document.querySelectorAll("*")) {
      if (el.id === "ds-bg" || el.closest("#ds-bg")) continue;
      for (const pseudo of [null, "::before", "::after"] as const) {
        const cs = getComputedStyle(el, pseudo);
        const bf =
          cs.getPropertyValue("backdrop-filter") ||
          cs.getPropertyValue("-webkit-backdrop-filter");
        if (bf && bf !== "none") {
          bad.push(
            `${el.tagName}#${el.id}.${String(el.className)}${pseudo ?? ""}: ${bf}`,
          );
        }
      }
    }
    return bad;
  });
  expect(
    violations,
    `backdrop-filter forbidden over canvas (${state})`,
  ).toEqual([]);
}

async function pixelDiffFraction(a: Buffer, b: Buffer): Promise<number> {
  const ra = await sharp(a).ensureAlpha().raw().toBuffer();
  const rb = await sharp(b).ensureAlpha().raw().toBuffer();
  const len = Math.min(ra.length, rb.length);
  const pixels = len / 4;
  let diff = 0;
  for (let i = 0; i < len; i += 4) {
    if (
      Math.abs(ra[i]! - rb[i]!) > 12 ||
      Math.abs(ra[i + 1]! - rb[i + 1]!) > 12 ||
      Math.abs(ra[i + 2]! - rb[i + 2]!) > 12
    ) {
      diff += 1;
    }
  }
  return pixels > 0 ? diff / pixels : 1;
}

async function imageStats(png: Buffer): Promise<{
  readonly meanLum: number;
  readonly stdevLum: number;
  readonly nonBlackFraction: number;
}> {
  const { data, info } = await sharp(png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const n = info.width * info.height;
  let lumSum = 0;
  let lumSqSum = 0;
  let nonBlack = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    lumSum += l;
    lumSqSum += l * l;
    if (r > 12 || g > 12 || b > 12) nonBlack += 1;
  }
  const meanLum = n > 0 ? lumSum / n : 0;
  const stdevLum =
    n > 0 ? Math.sqrt(Math.max(0, lumSqSum / n - meanLum * meanLum)) : 0;
  return {
    meanLum,
    stdevLum,
    nonBlackFraction: n > 0 ? nonBlack / n : 0,
  };
}

interface ScreenRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function diffPixelsOutsideRects(
  a: Buffer,
  b: Buffer,
  excluded: readonly ScreenRect[],
  tolerance = 14,
): Promise<number> {
  const ia = await sharp(a)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const ib = await sharp(b)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const w = Math.min(ia.info.width, ib.info.width);
  const h = Math.min(ia.info.height, ib.info.height);
  let diff = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let skip = false;
      for (const r of excluded) {
        if (x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) {
          skip = true;
          break;
        }
      }
      if (skip) continue;
      const i = (y * ia.info.width + x) * 4;
      const j = (y * ib.info.width + x) * 4;
      if (
        Math.abs(ia.data[i]! - ib.data[j]!) > tolerance ||
        Math.abs(ia.data[i + 1]! - ib.data[j + 1]!) > tolerance ||
        Math.abs(ia.data[i + 2]! - ib.data[j + 2]!) > tolerance
      ) {
        diff += 1;
      }
    }
  }
  return diff;
}

async function diffPixelsInsideRect(
  a: Buffer,
  b: Buffer,
  rect: ScreenRect,
  tolerance = 14,
): Promise<number> {
  const ia = await sharp(a)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const ib = await sharp(b)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(
    ia.info.width,
    ib.info.width,
    Math.ceil(rect.x + rect.width),
  );
  const y1 = Math.min(
    ia.info.height,
    ib.info.height,
    Math.ceil(rect.y + rect.height),
  );
  let diff = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * ia.info.width + x) * 4;
      const j = (y * ib.info.width + x) * 4;
      if (
        Math.abs(ia.data[i]! - ib.data[j]!) > tolerance ||
        Math.abs(ia.data[i + 1]! - ib.data[j + 1]!) > tolerance ||
        Math.abs(ia.data[i + 2]! - ib.data[j + 2]!) > tolerance
      ) {
        diff += 1;
      }
    }
  }
  return diff;
}

function watchErrors(page: Page) {
  const problems: string[] = [];
  const onConsole = (msg: { type: () => string; text: () => string }) => {
    if (msg.type() === "error") problems.push(`console error: ${msg.text()}`);
  };
  const onPageError = (err: Error) =>
    problems.push(`pageerror: ${err.message}`);
  const onRequestFailed = (req: {
    url: () => string;
    failure: () => { errorText: string } | null;
  }) => {
    problems.push(
      `requestfailed: ${req.url()} (${req.failure()?.errorText ?? "unknown"})`,
    );
  };
  const onResponse = (res: { status: () => number; url: () => string }) => {
    if (res.status() >= 400)
      problems.push(`http ${res.status()}: ${res.url()}`);
  };
  page.on("console", onConsole);
  page.on("pageerror", onPageError);
  page.on("requestfailed", onRequestFailed);
  page.on("response", onResponse);
  return {
    problems,
    stop() {
      page.off("console", onConsole);
      page.off("pageerror", onPageError);
      page.off("requestfailed", onRequestFailed);
      page.off("response", onResponse);
    },
  };
}

test.describe("standalone page without a server", () => {
  test.describe.configure({ mode: "default" });

  let temp: string;
  let standaloneOut: string;
  let serverOut: string;

  test.beforeAll(async ({ browserName }, info) => {
    void browserName;
    temp = await mkdtemp(
      join(tmpdir(), `mechanaria-standalone-w${info.workerIndex}-`),
    );
    standaloneOut = join(temp, "standalone-s6");
    serverOut = join(temp, "server-s6");
    await runBuild(sampleSixDir, standaloneOut, true);
    await runBuild(sampleSixDir, serverOut, false);
  });

  test.afterAll(async () => {
    if (temp) await rm(temp, { recursive: true, force: true });
  });

  test("standalone build writes WebP images, no workbench, noindex by default, and server build holds no rounds", async () => {
    const standaloneFiles = await listAllFiles(standaloneOut);
    const serverFiles = await listAllFiles(serverOut);

    // Standalone build: no workbench, no .tar, PNGs converted to WebP, standalone.json present.
    expect(standaloneFiles).not.toContain("workbench.html");
    expect(standaloneFiles.some((f) => f.endsWith(".tar"))).toBe(false);
    expect(standaloneFiles).toContain("game/standalone.json");
    expect(
      standaloneFiles.some(
        (f) => f.startsWith("game/assets/images/") && f.endsWith(".webp"),
      ),
    ).toBe(true);
    expect(
      standaloneFiles.some(
        (f) => f.startsWith("game/assets/images/") && f.endsWith(".png"),
      ),
    ).toBe(false);

    // Browser bundle never contains @emotiona/consumer's archive reader.
    const jsFiles = standaloneFiles.filter((f) => f.endsWith(".js"));
    for (const file of jsFiles) {
      const code = await readFile(join(standaloneOut, file), "utf8");
      expect(code).not.toContain("emotiona-consumer-pool-v1");
      expect(code).not.toContain("verifyArchive");
    }

    // Standalone index.html carries noindex and viewport-fit=cover (Sample Six enables page parts).
    const standaloneHtml = await readFile(
      join(standaloneOut, "index.html"),
      "utf8",
    );
    expect(standaloneHtml).toContain('<meta name="robots" content="noindex">');
    expect(standaloneHtml).toContain('name="mechanaria-standalone"');
    expect(standaloneHtml).toContain("viewport-fit=cover");

    // Server build: holds no standalone.json, no pool rounds, no .tar, no noindex.
    expect(serverFiles).not.toContain("game/standalone.json");
    expect(serverFiles.some((f) => f.endsWith(".tar"))).toBe(false);
    const serverHtml = await readFile(join(serverOut, "index.html"), "utf8");
    expect(serverHtml).not.toContain('name="mechanaria-standalone"');
    expect(serverHtml).not.toContain('<meta name="robots" content="noindex">');

    // Read the content of every written file in the server build and check for rounds and weights.
    const standaloneJson = JSON.parse(
      await readFile(join(standaloneOut, "game/standalone.json"), "utf8"),
    ) as {
      readonly mathIdentity: string;
      readonly weights: readonly string[];
      readonly rounds: readonly {
        readonly total: string;
        readonly wager: string;
        readonly events: readonly unknown[];
      }[];
      readonly recordedRounds?: Readonly<
        Record<
          string,
          {
            readonly total: string;
            readonly wager: string;
            readonly events: readonly unknown[];
          }
        >
      >;
    };
    const weightsPrefix = `"weights":[${standaloneJson.weights
      .slice(0, 4)
      .map((w) => JSON.stringify(w))
      .join(",")}`;
    const roundSignatures: string[] = [
      `"snapshotId":"${standaloneJson.mathIdentity}"`,
      ...Object.values(standaloneJson.recordedRounds ?? {}).map((r) =>
        JSON.stringify(r.events),
      ),
      ...standaloneJson.rounds.slice(0, 5).map((r) => JSON.stringify(r.events)),
    ];
    const leakedFiles: string[] = [];
    for (const file of serverFiles) {
      const content = (await readFile(join(serverOut, file))).toString("utf8");
      const hasWeights = content.includes(weightsPrefix);
      const hasRounds =
        roundSignatures.some((sig) => content.includes(sig)) ||
        /"wager":"\d+"[^}]*"events":\[/.test(content);
      if (hasWeights || hasRounds) {
        leakedFiles.push(
          `${file} (${[hasRounds && "rounds", hasWeights && "weights"].filter(Boolean).join("+")})`,
        );
      }
    }
    // workbench.html is the one documented exception: it holds only the five recorded
    // workbench rounds (pre-existing before this slice) and no pool weights.
    expect(leakedFiles).toEqual(["workbench.html (rounds)"]);
    const workbenchHtml = await readFile(
      join(serverOut, "workbench.html"),
      "utf8",
    );
    const embeddedMatch = workbenchHtml.match(
      /<script[^>]*id="recorded-rounds"[^>]*>([\s\S]*?)<\/script>/,
    );
    expect(embeddedMatch).not.toBeNull();
    const embeddedRounds = JSON.parse(embeddedMatch![1]!) as Record<
      string,
      unknown
    >;
    expect(Object.keys(embeddedRounds)).toHaveLength(6);
  });

  test("plays 50 rounds offline, keeps balance and last grid on the rendered page across reload, and recovers from corrupt tab state", async ({
    browser,
  }) => {
    const sampleScene = readScene(
      JSON.parse(
        await readFile(join(sampleSixDir, "scene/scene.json"), "utf8"),
      ) as unknown,
    );
    const boxes480 = gameBoxesAt(sampleScene, 480, 270);
    const toClip = (id: string, inset = 0) => {
      const b = boxes480.find((box) => box.id === id);
      if (!b) throw new Error(`Missing box ${id}`);
      const x = Math.max(0, Math.floor(b.left) + inset);
      const y = Math.max(0, Math.floor(b.top) + inset);
      const width = Math.max(4, Math.ceil(b.right) - x - inset);
      const height = Math.max(4, Math.ceil(b.bottom) - y - inset);
      return { x, y, width, height };
    };
    const gridClip = toClip("reel-cells", 2);
    const balanceClip = toClip("balance-readout", 0);

    const staticServer = await serveStatic(standaloneOut);
    const ctx = await browser.newContext({
      viewport: { width: 480, height: 270 },
    });
    const page = await ctx.newPage();
    const watcher = watchErrors(page);
    try {
      await page.clock.install();
      await page.goto(staticServer.url);
      await expect(page.locator(".sl")).toBeVisible();
      await expect(page.getByRole("button", { name: "Spin" })).toBeDisabled();
      await page.clock.runFor(4000);
      await expect(page.locator(".sl")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
      await settleClock(page, { drawLess: true });

      type StoredTabState = {
        balance: string;
        lastRound?: {
          outcome: string;
          requestId: string;
          bet: string;
          balance: string;
          round?: { wager: string; total: string; events: unknown[] };
        };
      };
      const readTab = () =>
        page.evaluate(() => {
          const key = Object.keys(sessionStorage).find((k) =>
            k.startsWith("mechanaria:standalone:"),
          );
          const raw = key ? sessionStorage.getItem(key) : null;
          return raw ? (JSON.parse(raw) as StoredTabState) : null;
        });

      const initialState = await readTab();
      expect(initialState?.balance).toBe("100000");
      const startBalance = BigInt(initialState!.balance);

      // Switch the browser offline and play 50 distinct rounds, counting every started
      // and settled spin and checking exact bet/win accounting on every round.
      await ctx.setOffline(true);
      const raise = page.getByRole("button", {
        name: "Raise the bet",
        exact: true,
      });
      const seenRequestIds = new Set<string>();
      let prevRequestId: string | undefined;
      let prevBalance = startBalance;
      let totalBet = 0n;
      let totalWon = 0n;

      for (let i = 0; i < 50; i += 1) {
        await page.keyboard.press("Space");
        await page.clock.runFor(100);
        // Skip quickly so 50 offline rounds stay well under the CI time budget.
        await page.keyboard.press("Space");
        for (let step = 0; step < 30; step += 1) {
          if (await raise.isEnabled()) break;
          await page.clock.runFor(200);
        }
        await expect(raise).toBeEnabled();

        const current = await readTab();
        expect(current?.lastRound?.outcome, `round ${i + 1} must settle`).toBe(
          "settled",
        );
        const reqId = current!.lastRound!.requestId;
        expect(
          reqId,
          `round ${i + 1} must start a new spin with a distinct requestId`,
        ).not.toBe(prevRequestId);
        expect(
          seenRequestIds.has(reqId),
          `round ${i + 1} requestId must not repeat`,
        ).toBe(false);
        seenRequestIds.add(reqId);
        prevRequestId = reqId;

        const bet = BigInt(current!.lastRound!.bet);
        const round = current!.lastRound!.round!;
        const winStr = toMinorUnits(
          round.total,
          current!.lastRound!.bet,
          round.wager,
        );
        expect(
          winStr,
          `round ${i + 1} payout must be whole minor units`,
        ).toBeDefined();
        const won = BigInt(winStr!);
        const nextBalance = BigInt(current!.balance);
        expect(
          nextBalance,
          `round ${i + 1} balance must equal previous - bet + won`,
        ).toBe(prevBalance - bet + won);
        totalBet += bet;
        totalWon += won;
        prevBalance = nextBalance;
      }
      expect(seenRequestIds.size).toBe(50);
      expect(prevBalance).toBe(startBalance - totalBet + totalWon);
      expect(watcher.problems).toEqual([]);

      // Let idle animations settle and capture the ACTUAL rendered reel grid and balance readout.
      await page.clock.runFor(500);
      const beforeGridPng = await page.screenshot({ clip: gridClip });
      const beforeBalancePng = await page.screenshot({ clip: balanceClip });
      const beforeReload = await page.evaluate(() => {
        const key = Object.keys(sessionStorage).find((k) =>
          k.startsWith("mechanaria:standalone:"),
        );
        return key ? sessionStorage.getItem(key) : null;
      });
      expect(beforeReload).not.toBeNull();

      // Re-enable static file serving (still NO API server) and reload:
      // both stored state AND the actual rendered last grid & balance on the page must match.
      await ctx.setOffline(false);
      await page.reload();
      await expect(page.locator(".sl")).toBeVisible();
      await expect(page.getByRole("button", { name: "Spin" })).toBeDisabled();
      await page.clock.runFor(4000);
      await expect(page.locator(".sl")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
      await settleClock(page, { drawLess: true });
      await page.clock.runFor(500);

      const afterReload = await page.evaluate(() => {
        const key = Object.keys(sessionStorage).find((k) =>
          k.startsWith("mechanaria:standalone:"),
        );
        return key ? sessionStorage.getItem(key) : null;
      });
      expect(afterReload).toBe(beforeReload);

      const afterGridPng = await page.screenshot({ clip: gridClip });
      const afterBalancePng = await page.screenshot({ clip: balanceClip });
      for (const [label, png, minLum, minStdev, minNonBlack] of [
        ["before reload grid", beforeGridPng, 20, 15, 0.5],
        ["after reload grid", afterGridPng, 20, 15, 0.5],
        ["before reload balance", beforeBalancePng, 10, 10, 0.1],
        ["after reload balance", afterBalancePng, 10, 10, 0.1],
      ] as const) {
        const stats = await imageStats(png);
        expect(
          stats.meanLum,
          `${label} must not be black/empty (meanLum=${stats.meanLum.toFixed(1)})`,
        ).toBeGreaterThan(minLum);
        expect(
          stats.stdevLum,
          `${label} must show visible content, not a flat fill (stdev=${stats.stdevLum.toFixed(1)})`,
        ).toBeGreaterThan(minStdev);
        expect(
          stats.nonBlackFraction,
          `${label} must contain non-black pixels (fraction=${stats.nonBlackFraction.toFixed(2)})`,
        ).toBeGreaterThan(minNonBlack);
      }
      expect(
        await pixelDiffFraction(beforeGridPng, afterGridPng),
        "rendered last reel grid on the page must match across reload",
      ).toBeLessThan(0.01);
      expect(
        await pixelDiffFraction(beforeBalancePng, afterBalancePng),
        "rendered balance readout on the page must match across reload",
      ).toBeLessThan(0.01);

      // Corrupt tab storage -> reloads cleanly with startBalance, fresh rendered state, and zero errors.
      await page.evaluate(() => {
        for (const k of Object.keys(sessionStorage)) {
          if (k.startsWith("mechanaria:standalone:")) {
            sessionStorage.setItem(k, '{"sessionId":"bad","balance":"-9.99"}');
          }
        }
      });
      await page.reload();
      await expect(page.locator(".sl")).toBeVisible();
      await expect(page.getByRole("button", { name: "Spin" })).toBeDisabled();
      await page.clock.runFor(4000);
      await expect(page.locator(".sl")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
      await settleClock(page, { drawLess: true });
      await page.clock.runFor(500);
      const recovered = await readTab();
      expect(recovered?.balance).toBe("100000");
      if (prevBalance !== startBalance) {
        const resetBalancePng = await page.screenshot({ clip: balanceClip });
        expect(
          await pixelDiffFraction(beforeBalancePng, resetBalancePng),
          "rendered balance clip must visibly change when balance resets to startBalance",
        ).toBeGreaterThan(0.005);
      }
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
      await ctx.close();
      await staticServer.stop();
    }
  });

  test("standalone ?check answers its own recorded rounds in order with no server", async ({
    browser,
  }) => {
    const staticServer = await serveStatic(standaloneOut);
    const ctx = await browser.newContext({
      viewport: { width: 225, height: 400 },
    });
    const page = await ctx.newPage();
    const watcher = watchErrors(page);
    try {
      await page.clock.install();
      for (let run = 0; run < 2; run += 1) {
        await page.goto(`${staticServer.url}?check`);
        const box = page.locator("#mechanaria-check-result");
        for (let step = 0; step < 140; step += 1) {
          await page.clock.runFor(500);
          const text = (await box.textContent().catch(() => "")) ?? "";
          if (
            text.includes("Play the game") ||
            text.includes("Check refused")
          ) {
            break;
          }
        }
        await expect(box).toBeVisible();
        await expect(box).toContainText("Play the game");
        // Recorded-round buttons stay mounted and disabled during ?check so all page parts are active.
        const roundBtns = page.locator("#ds-rounds .ds-round-btn");
        expect(await roundBtns.count()).toBeGreaterThan(0);
        for (let b = 0; b < (await roundBtns.count()); b += 1) {
          await expect(roundBtns.nth(b)).toBeDisabled();
        }
        const text = (await box.textContent()) ?? "";
        expect(text).toContain("spin:");
        expect(text).toContain("big-win:");
        expect(text).toContain("special-win:");
        expect(text).toContain("next-spin:");
        expect(text).not.toContain("Check refused");
      }
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
      await ctx.close();
      await staticServer.stop();
    }
  });

  test("recorded-round buttons fit safe areas without overlaps across all 5 sizes, explain chosen results, and use no backdrop-filter in any state", async ({
    browser,
  }) => {
    const staticServer = await serveStatic(standaloneOut);
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 720 },
    });
    const page = await ctx.newPage();
    const watcher = watchErrors(page);
    try {
      // Hold one image via a pre-created promise so releaseHold() can never race or hang.
      let releaseHold!: () => void;
      const holdReleased = new Promise<void>((resolve) => {
        releaseHold = resolve;
      });
      let heldOnce = false;
      await page.route(
        "**/images/pictures/landscape-background.webp",
        async (route) => {
          if (!heldOnce) {
            heldOnce = true;
            await holdReleased;
          }
          await route.continue();
        },
      );
      await page.goto(staticServer.url);
      await expect(page.locator(".sl")).toBeVisible();
      await assertNoBackdropFilterOverCanvas(page, "loading");
      releaseHold();

      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
        timeout: 30_000,
      });
      await expect(page.locator(".sl")).toHaveCount(0);
      await assertNoBackdropFilterOverCanvas(page, "playing");

      const roundsBar = page.locator("#ds-rounds");
      await expect(roundsBar).toBeVisible();
      const bigWinBtn = roundsBar.getByRole("button", { name: "Big win" });
      const specialBtn = roundsBar.getByRole("button", { name: "Special win" });
      await expect(bigWinBtn).toBeEnabled();
      await expect(specialBtn).toBeEnabled();

      // Info dialog explains that the round buttons play an ordinary round with a chosen result.
      await page.locator("#ds-info-btn").click();
      await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
      await expect(page.locator("#ds-info-pop")).toContainText(
        "The round buttons play an ordinary round with a chosen result.",
      );
      await assertNoBackdropFilterOverCanvas(page, "window open");
      await page.keyboard.press("Escape");
      await expect(page.locator("#ds-info-pop")).toBeHidden();

      // Check every element and pseudo-element over the canvas while buttons are pressed
      // AND when they are genuinely clicked (releasing on the button itself).
      for (const target of [
        { label: "info button", locator: page.locator("#ds-info-btn") },
        { label: "fullscreen button", locator: page.locator("#ds-fs") },
        { label: "recorded-round button", locator: bigWinBtn },
      ]) {
        const box = await target.locator.boundingBox();
        expect(box, `${target.label} must have a bounding box`).not.toBeNull();
        await page.mouse.move(
          box!.x + box!.width / 2,
          box!.y + box!.height / 2,
        );
        await page.mouse.down();
        await assertNoBackdropFilterOverCanvas(
          page,
          `button pressed: ${target.label}`,
        );
        await page.mouse.up();
        if (target.label === "info button") {
          await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
          await assertNoBackdropFilterOverCanvas(page, "info button clicked");
          await page.keyboard.press("Escape");
          await expect(page.locator("#ds-info-pop")).toBeHidden();
        } else if (target.label === "fullscreen button") {
          await expect(page.locator("#ds-fs")).toHaveAttribute(
            "aria-pressed",
            "true",
          );
          await assertNoBackdropFilterOverCanvas(
            page,
            "fullscreen button clicked",
          );
          await page.locator("#ds-fs").click();
          await expect(page.locator("#ds-fs")).toHaveAttribute(
            "aria-pressed",
            "false",
          );
        } else {
          await expect(bigWinBtn).toBeDisabled();
          await expect(bigWinBtn).toHaveClass(/ds-round-active/);
          await assertNoBackdropFilterOverCanvas(
            page,
            "recorded-round button clicked (active & running)",
          );
          await page.evaluate(() => {
            if (document.activeElement instanceof HTMLElement) {
              document.activeElement.blur();
            }
          });
          await page.keyboard.press("Space");
          await expect(bigWinBtn).toBeEnabled({ timeout: 15_000 });
          await assertNoBackdropFilterOverCanvas(
            page,
            "recorded-round button after round settled",
          );
        }
      }

      const sampleScene = readScene(
        JSON.parse(
          await readFile(join(sampleSixDir, "scene/scene.json"), "utf8"),
        ) as unknown,
      );

      // Check all 5 Verify viewports plus realistic notch safe-area insets.
      const viewports = [
        {
          width: 360,
          height: 640,
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
        },
        {
          width: 390,
          height: 844,
          insets: { top: 59, right: 0, bottom: 34, left: 0 },
        },
        {
          width: 892,
          height: 412,
          insets: { top: 0, right: 59, bottom: 21, left: 59 },
        },
        {
          width: 1280,
          height: 720,
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
        },
        {
          width: 1920,
          height: 1080,
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
        },
      ] as const;

      for (const vp of viewports) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.evaluate((insets) => {
          const root = document.documentElement.style;
          root.setProperty("--ds-safe-top", `${insets.top}px`);
          root.setProperty("--ds-safe-right", `${insets.right}px`);
          root.setProperty("--ds-safe-bottom", `${insets.bottom}px`);
          root.setProperty("--ds-safe-left", `${insets.left}px`);
        }, vp.insets);
        await page.waitForFunction(
          ([w, h]) => window.innerWidth === w && window.innerHeight === h,
          [vp.width, vp.height] as const,
        );

        const gameBoxes = gameBoxesAt(sampleScene, vp.width, vp.height);
        await expect
          .poll(
            () =>
              page.evaluate(
                ({ insets, boxes }) => {
                  const vw = window.innerWidth;
                  const vh = window.innerHeight;
                  const barEl =
                    document.querySelector<HTMLElement>("#ds-rounds")!;
                  if (barEl.closest("#ds-info-pop")) {
                    return {
                      outOfSafe: [] as string[],
                      overlaps: [] as string[],
                    };
                  }
                  const bar = barEl.getBoundingClientRect();
                  const blocked = [...boxes];
                  for (const sel of ["#ds-fs", "#ds-info-btn", ".sb-credit"]) {
                    const el = document.querySelector<HTMLElement>(sel);
                    if (!el || el.closest("#ds-info-pop")) continue;
                    const r = el.getBoundingClientRect();
                    blocked.push({
                      id: sel,
                      left: r.left,
                      top: r.top,
                      right: r.right,
                      bottom: r.bottom,
                    });
                  }
                  const outOfSafe: string[] = [];
                  if (bar.top < insets.top - 1)
                    outOfSafe.push(`top ${bar.top} < ${insets.top}`);
                  if (bar.left < insets.left - 1)
                    outOfSafe.push(`left ${bar.left} < ${insets.left}`);
                  if (bar.right > vw - insets.right + 1)
                    outOfSafe.push(`right ${bar.right} > ${vw - insets.right}`);
                  if (bar.bottom > vh - insets.bottom + 1)
                    outOfSafe.push(
                      `bottom ${bar.bottom} > ${vh - insets.bottom}`,
                    );

                  const overlaps: string[] = [];
                  for (const g of blocked) {
                    if (
                      bar.left < g.right &&
                      bar.right > g.left &&
                      bar.top < g.bottom &&
                      bar.bottom > g.top
                    ) {
                      overlaps.push(g.id);
                    }
                  }
                  return { outOfSafe, overlaps };
                },
                { insets: vp.insets, boxes: gameBoxes },
              ),
            {
              message: `rounds bar must fit safe area with no overlaps at ${vp.width}x${vp.height}`,
            },
          )
          .toEqual({ outOfSafe: [], overlaps: [] });
      }

      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
      await ctx.close();
      await staticServer.stop();
    }
  });

  test("recorded-round buttons pay exact records, ignore clicks while running, and support keyboard", async ({
    browser,
  }) => {
    const staticServer = await serveStatic(standaloneOut);
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 720 },
    });
    const page = await ctx.newPage();
    const watcher = watchErrors(page);
    try {
      await page.goto(staticServer.url);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
        timeout: 30_000,
      });
      await expect(page.locator(".sl")).toHaveCount(0);

      const roundsBar = page.locator("#ds-rounds");
      const bigWinBtn = roundsBar.getByRole("button", { name: "Big win" });
      const specialBtn = roundsBar.getByRole("button", { name: "Special win" });
      await expect(bigWinBtn).toBeEnabled();
      await expect(specialBtn).toBeEnabled();

      const readTabState = () =>
        page.evaluate(() => {
          const key = Object.keys(sessionStorage).find((k) =>
            k.startsWith("mechanaria:standalone:"),
          );
          if (!key) return null;
          return JSON.parse(sessionStorage.getItem(key)!) as {
            balance: string;
            lastRound?: {
              outcome: string;
              bet: string;
              balance: string;
              round?: { total: string };
            };
          };
        });

      // Click "Big win" -> pays exact recorded 8x bet (800 at bet 100 => balance 100700).
      // While running, buttons are disabled and forced clicks do nothing.
      await bigWinBtn.click();
      await expect(bigWinBtn).toBeDisabled();
      await expect(specialBtn).toBeDisabled();
      await specialBtn.click({ force: true });
      await bigWinBtn.click({ force: true });
      // Blur button before pressing Space so skip runs cleanly, then verify exact payout.
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      });
      await page.keyboard.press("Space");
      await expect(bigWinBtn).toBeEnabled({ timeout: 15_000 });
      const afterBigWin = await readTabState();
      expect(afterBigWin?.balance).toBe("100700");
      expect(afterBigWin?.lastRound?.round?.total).toBe("8000000");

      // Keyboard reaches "Special win" and Enter plays the feature round (second look + exact payout).
      await specialBtn.focus();
      await expect(specialBtn).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(specialBtn).toBeDisabled();
      await expect(
        page.locator('#ds-bg .ds-bg-layer[data-look="second"]'),
      ).toHaveClass(/ds-bg-active/, { timeout: 10_000 });
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      });
      await page.keyboard.press("Space");
      await expect(specialBtn).toBeEnabled({ timeout: 15_000 });
      const afterFeature = await readTabState();
      expect(BigInt(afterFeature?.balance ?? "0")).toBeGreaterThan(100_700n);
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
      await ctx.close();
      await staticServer.stop();
    }
  });

  async function onStandalone(
    browser: Browser,
    viewport: { width: number; height: number },
    use: (page: Page) => Promise<void>,
  ) {
    const staticServer = await serveStatic(standaloneOut);
    const ctx = await browser.newContext({ viewport });
    const page = await ctx.newPage();
    const watcher = watchErrors(page);
    try {
      await page.goto(staticServer.url);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
        timeout: 30_000,
      });
      await expect(page.locator(".sl")).toHaveCount(0);
      await use(page);
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
      await ctx.close();
      await staticServer.stop();
    }
  }

  // So small that the round buttons stand in the info window.
  const small = { width: 400, height: 240 };

  test("a recorded round picked by pointer leaves Space to the game, also in a window opened by key", async ({
    browser,
  }) => {
    await onStandalone(browser, small, async (page) => {
      await page.locator("#ds-info-btn").focus();
      await page.keyboard.press("Enter");
      const round = page.locator("#ds-info-pop #ds-rounds button").first();
      await round.click();
      await expect(page.locator("#ds-info-pop")).toBeHidden();
      await expect(round).toBeEnabled();
      await page.keyboard.press("Space");
      await expect(round).toBeDisabled();
      await expect(page.locator("#ds-info-pop")).toBeHidden();
    });
  });

  test("a recorded round picked by key returns the focus to the info button", async ({
    browser,
  }) => {
    await onStandalone(browser, small, async (page) => {
      const info = page.locator("#ds-info-btn");
      await info.focus();
      await page.keyboard.press("Enter");
      await page.locator("#ds-info-pop #ds-rounds button").first().focus();
      await page.keyboard.press("Enter");
      await expect(page.locator("#ds-info-pop")).toBeHidden();
      await expect(info).toBeFocused();
    });
  });

  test("a press dragged off a round button leaves Space to the game", async ({
    browser,
  }) => {
    await onStandalone(browser, { width: 640, height: 360 }, async (page) => {
      const round = page.locator("#ds-rounds button").first();
      await round.hover();
      await page.mouse.down();
      await page.mouse.move(320, 180);
      await page.mouse.up();
      await expect(round).toBeEnabled();
      await page.keyboard.press("Space");
      // Read once, as the spin starts: a played round would mark its button.
      const during = await page.waitForFunction(() => {
        const first =
          document.querySelector<HTMLButtonElement>("#ds-rounds button");
        return first?.disabled ? first.className : undefined;
      });
      expect(await during.jsonValue()).toBe("ds-round-btn");
    });
  });

  for (const [what, selector] of [
    ["info", "#ds-info-btn"],
    ["full screen", "#ds-fs"],
  ] as const) {
    test(`a round button clicked while the ${what} button has the focus gives Space to the game`, async ({
      browser,
    }) => {
      await onStandalone(browser, { width: 640, height: 360 }, async (page) => {
        const button = page.locator(selector);
        for (let press = 0; press < 10; press += 1) {
          if (await button.evaluate((el) => el === document.activeElement)) {
            break;
          }
          await page.keyboard.press("Tab");
        }
        await expect(button).toBeFocused();
        const round = page.locator("#ds-rounds button").last();
        await round.click();
        await expect(round).toBeDisabled();
        await expect(round).toBeEnabled({ timeout: 30_000 });

        await page.keyboard.press("Space");
        await expect(round).toBeDisabled();
        await expect(page.locator("#ds-info-pop")).toBeHidden();
        await expect(page.locator("#ds-fs")).toHaveAttribute(
          "aria-pressed",
          "false",
        );
      });
    });
  }

  test("recorded-round quiet loss button renders plain text, pays 0, and triggers no celebration on any frame", async ({
    browser,
  }) => {
    const basePage = JSON.parse(
      await readFile(join(sampleSixDir, "page.json"), "utf8"),
    ) as Record<string, unknown>;
    const manifest = JSON.parse(
      await readFile(join(sampleSixDir, "assets/manifest.json"), "utf8"),
    ) as { sounds: Record<string, { seconds: number }> };
    const sampleScene = readScene(
      JSON.parse(
        await readFile(join(sampleSixDir, "scene/scene.json"), "utf8"),
      ) as unknown,
    );

    // Expose the live engine model reader from the built page-host chunk so we check
    // the engine's own `settled.celebrates`, `settled.win`, `shown.win`, and `round.cursor`.
    const standaloneFiles = await listAllFiles(standaloneOut);
    const pageHostRel = standaloneFiles.find(
      (f) => f.startsWith("assets/page-host") && f.endsWith(".js"),
    );
    expect(
      pageHostRel,
      "standalone build must emit a page-host chunk",
    ).toBeDefined();
    const rawPageHost = await readFile(
      join(standaloneOut, pageHostRel!),
      "utf8",
    );
    const patchedPageHost = rawPageHost
      .replace(
        /([A-Za-z_$][\w$]*)\.subscribe\(\[["'`]lifecycle["'`]\]/,
        '(window.__readStandaloneModel=(f)=>$1.read(f),$1).subscribe(["lifecycle"]',
      )
      .replace(
        /stage:([A-Za-z_$][\w$]*)\.running,texts:/,
        "stage:(window.__snapStandaloneStage=()=>$1.running.snap(),$1.running),texts:",
      );
    expect(
      patchedPageHost,
      "page-host chunk must contain lifecycle subscription and stage handle to hook live probes",
    ).not.toBe(rawPageHost);
    expect(
      patchedPageHost,
      "page-host chunk must hook __snapStandaloneStage",
    ).toContain("__snapStandaloneStage");

    const baseStandalone = JSON.parse(
      await readFile(join(standaloneOut, "game/standalone.json"), "utf8"),
    ) as {
      recordedRounds?: Record<string, unknown>;
      weights: string[];
      rounds: unknown[];
    };
    const lossRound = baseStandalone.recordedRounds?.["loss"];
    expect(lossRound, "standalone data must include loss round").toBeDefined();

    const viewport = { width: 480, height: 270 } as const;
    const lossServer = await serveStatic(standaloneOut, {
      "game/page.json": JSON.stringify({
        ...basePage,
        recordedRounds: [{ round: "loss", label: "Quiet <loss>" }],
      }),
      "game/standalone.json": JSON.stringify({
        ...baseStandalone,
        weights: ["1"],
        rounds: [lossRound],
      }),
      [pageHostRel!]: patchedPageHost,
    });
    const ctx = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
    });
    const stepMs = 50;
    const readModelOn = (targetPage: Page, field: string) =>
      targetPage.evaluate(
        (f) =>
          (
            Reflect.get(window, "__readStandaloneModel") as
              ((k: string) => unknown) | undefined
          )?.(f),
        field,
      );
    const prepareQuietPage = async (targetPage: Page) => {
      await targetPage.clock.install({ time: 1_700_000_000_000 });
      await targetPage.goto(lossServer.url);
      await expect(
        targetPage.getByRole("button", { name: "Spin", exact: true }),
      ).toBeAttached({ timeout: 10_000 });
      await targetPage.clock.pauseAt(1_700_000_060_000);
      await drawLess(targetPage);
      await targetPage.clock.runFor(4_000);
      await expect(targetPage.locator(".sl")).toHaveCount(0);
      await expect(
        targetPage.getByRole("button", { name: "Spin", exact: true }),
      ).toBeEnabled();
      await targetPage.waitForFunction(
        () => {
          const fs = document.querySelector<HTMLElement>("#ds-fs");
          const rounds = document.querySelector<HTMLElement>("#ds-rounds");
          const fsReady =
            !fs || Number.parseFloat(getComputedStyle(fs).opacity) >= 0.85;
          const roundsReady =
            !rounds ||
            Boolean(rounds.closest("#ds-info-pop")) ||
            Number.parseFloat(getComputedStyle(rounds).opacity) >= 0.99;
          return fsReady && roundsReady;
        },
        undefined,
        { polling: 50 },
      );
      // Align breathing phase identically across both pages before starting the spin.
      await targetPage.evaluate(() =>
        (Reflect.get(window, "__snapStandaloneStage") as () => void)(),
      );
      await targetPage.clock.runFor(stepMs);
    };

    // Phase A: fresh page playing the exact same loss round as an ordinary Spin
    // with exact 50 ms frames (drawLess) so every rendered frame is captured.
    const ordinaryFrames: Buffer[] = [];
    const refPage = await ctx.newPage();
    try {
      await prepareQuietPage(refPage);
      await refPage.keyboard.press("Space");
      await expect(
        refPage.getByRole("button", { name: "Raise the bet" }),
      ).toBeDisabled();
      await expect(
        refPage.getByRole("button", { name: "Spin", exact: true }),
      ).toBeEnabled();
      let refSawRunning = false;
      let refPostRestMs = 0;
      for (let elapsed = 0; elapsed <= 4000; elapsed += stepMs) {
        const lifecycle = String(await readModelOn(refPage, "lifecycle"));
        if (lifecycle !== "idle") refSawRunning = true;
        ordinaryFrames.push(await refPage.screenshot());
        if (refSawRunning && lifecycle === "idle") {
          refPostRestMs += stepMs;
          if (refPostRestMs >= 600) break;
        }
        await refPage.clock.runFor(stepMs);
      }
      expect(refSawRunning, "reference ordinary loss must run").toBe(true);
      expect(ordinaryFrames.length).toBeGreaterThan(20);
    } finally {
      await refPage.close();
    }

    // Phase B: fresh page with identical starting reel phase, balance, and 50 ms frame clock.
    const page = await ctx.newPage();
    const watcher = watchErrors(page);
    try {
      await listenToSpeakers(page);
      await prepareQuietPage(page);
      const raiseBet = page.getByRole("button", { name: "Raise the bet" });
      const spinBtn = page.getByRole("button", { name: "Spin", exact: true });
      const readModel = (field: string) => readModelOn(page, field);
      expect(await readModel("lifecycle")).toBe("idle");

      // Wait for corner-button CSS fade-ins to settle before capturing baseline.
      await page.waitForFunction(
        () => {
          const fs = document.querySelector<HTMLElement>("#ds-fs");
          const rounds = document.querySelector<HTMLElement>("#ds-rounds");
          const fsReady =
            !fs || Number.parseFloat(getComputedStyle(fs).opacity) >= 0.85;
          const roundsReady =
            !rounds ||
            Boolean(rounds.closest("#ds-info-pop")) ||
            Number.parseFloat(getComputedStyle(rounds).opacity) >= 0.99;
          return fsReady && roundsReady;
        },
        undefined,
        { polling: 50 },
      );

      const quietBtn = page.locator("#ds-rounds .ds-round-btn").first();
      const inInfo = await page.evaluate(() =>
        Boolean(document.querySelector("#ds-info-pop #ds-rounds")),
      );

      // Compute exact scene boxes on screen (win-readout is NOT excluded so any win display fails).
      const boxes = gameBoxesAt(sampleScene, viewport.width, viewport.height);
      const padRect = (id: string, pad = 4): ScreenRect => {
        const b = boxes.find((box) => box.id === id);
        if (!b) throw new Error(`Missing scene box ${id}`);
        return {
          x: Math.max(0, Math.floor(b.left - pad)),
          y: Math.max(0, Math.floor(b.top - pad)),
          width: Math.ceil(b.right - b.left + pad * 2),
          height: Math.ceil(b.bottom - b.top + pad * 2),
        };
      };
      const openingBox = padRect("reel-cells", 6);
      const balanceBox = padRect("balance-readout", 2);
      const winBox = padRect("win-readout", 0);
      const spinBox = padRect("spin-button", 2);
      const betMinusBox = padRect("bet-minus", 2);
      const betPlusBox = padRect("bet-plus", 2);
      const fsBox = await page.locator("#ds-fs").boundingBox();
      const allowedSpinRegions: ScreenRect[] = [
        openingBox,
        balanceBox,
        spinBox,
        betMinusBox,
        betPlusBox,
        ...(fsBox
          ? [
              {
                x: Math.max(0, Math.floor(fsBox.x - 2)),
                y: Math.max(0, Math.floor(fsBox.y - 2)),
                width: Math.ceil(fsBox.width + 4),
                height: Math.ceil(fsBox.height + 4),
              },
            ]
          : []),
      ];
      const infoBtnBox = await page.locator("#ds-info-btn").boundingBox();
      if (infoBtnBox) {
        allowedSpinRegions.push({
          x: Math.max(0, Math.floor(infoBtnBox.x - 4)),
          y: Math.max(0, Math.floor(infoBtnBox.y - 4)),
          width: Math.ceil(infoBtnBox.width + 8),
          height: Math.ceil(infoBtnBox.height + 8),
        });
      }
      if (!inInfo) {
        const roundsRectRaw = await page.locator("#ds-rounds").boundingBox();
        expect(
          roundsRectRaw,
          "visible on-page #ds-rounds must have a bounding box",
        ).not.toBeNull();
        allowedSpinRegions.push({
          x: Math.max(0, Math.floor(roundsRectRaw!.x - 4)),
          y: Math.max(0, Math.floor(roundsRectRaw!.y - 4)),
          width: Math.ceil(roundsRectRaw!.width + 8),
          height: Math.ceil(roundsRectRaw!.height + 8),
        });
      }

      // Capture calm baseline picture before Phase B (and prove it is not black).
      const baselinePagePng = await page.screenshot();
      const baseStats = await imageStats(baselinePagePng);
      expect(baseStats.meanLum).toBeGreaterThan(15);
      expect(baseStats.stdevLum).toBeGreaterThan(15);

      // Open info window first when #ds-rounds lives inside it (e.g. wider fonts at 480x270).
      if (inInfo) {
        await page.locator("#ds-info-btn").click();
        await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
      }
      // Label is plain text, never parsed as markup.
      await expect(quietBtn).toHaveText("Quiet <loss>");
      await expect(quietBtn).toBeEnabled();

      const soundsBefore = (await soundsInOrder(page, manifest.sounds)).length;

      // Continuous DOM watcher (MutationObserver + per-rAF scan): catches even a 1-frame
      // celebration overlay/text or second-look border inserted between Playwright steps.
      await page.evaluate(() => {
        const violations: string[] = [];
        const allowedIds = new Set([
          "ds-bg",
          "ds-fs",
          "ds-info-btn",
          "ds-info-pop",
          "ds-rounds",
          "ds-rounds-safe-probe",
          "ds-chrome-safe-probe",
        ]);
        const scanDom = (source: string) => {
          for (const el of document.body.querySelectorAll<HTMLElement>("*")) {
            if (
              el.tagName === "CANVAS" ||
              el.tagName === "SCRIPT" ||
              el.tagName === "STYLE" ||
              el.tagName === "PROGRESS"
            ) {
              continue;
            }
            const cs = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            const visible =
              !el.hidden &&
              cs.display !== "none" &&
              cs.visibility !== "hidden" &&
              Number.parseFloat(cs.opacity) > 0.01 &&
              r.width > 1 &&
              r.height > 1;
            if (!visible) continue;
            const known =
              allowedIds.has(el.id) ||
              el.classList.contains("sb-credit") ||
              el.classList.contains("page-buttons") ||
              el.getAttribute("role") === "status" ||
              Boolean(
                el.closest(
                  "#ds-bg, #ds-fs, #ds-info-btn, #ds-info-pop, #ds-rounds, .sb-credit, .page-buttons",
                ),
              );
            if (!known) {
              violations.push(
                `${source}:unexpected:${el.tagName}#${el.id}.${String(el.className)}:"${(el.textContent ?? "").trim()}"`,
              );
            }
            let directText = "";
            for (const node of el.childNodes) {
              if (node.nodeType === Node.TEXT_NODE) {
                directText += node.textContent ?? "";
              }
            }
            const trimmed = directText.trim();
            if (
              trimmed &&
              trimmed !== "Quiet <loss>" &&
              /\b(big\s*win|mega\s*win|super\s*win|win|jackpot|bonus|congrat)\b/i.test(
                trimmed,
              )
            ) {
              violations.push(`${source}:text:"${trimmed}"`);
            }
          }
          if (
            document.querySelectorAll(
              '#ds-bg .ds-bg-layer[data-look="second"].ds-bg-active',
            ).length > 0
          ) {
            violations.push(`${source}:second-look-active`);
          }
        };
        let active = true;
        const observer = new MutationObserver(() => {
          if (active) scanDom("mutation");
        });
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          characterData: true,
        });
        const onFrame = () => {
          if (!active) return;
          scanDom("raf");
          requestAnimationFrame(onFrame);
        };
        requestAnimationFrame(onFrame);
        Reflect.set(window, "__quietLossDomWatch", {
          violations,
          scanNow: () => scanDom("step"),
          stop: () => {
            active = false;
            observer.disconnect();
          },
        });
      });

      // Phase B: press "Quiet <loss>" (closes info window immediately if inside it) and inspect every step.
      await quietBtn.click();
      if (inInfo) {
        await expect(page.locator("#ds-info-pop")).toBeHidden();
      }
      await expect(raiseBet).toBeDisabled();
      await expect(spinBtn).toBeEnabled();
      let reelsRestPng: Buffer | undefined;
      let sawRunning = false;

      for (let i = 0; i < ordinaryFrames.length; i += 1) {
        const elapsed = i * stepMs;
        const lifecycle = String(await readModel("lifecycle"));
        const celebrates = await readModel("settled.celebrates");
        const settledWin = String(await readModel("settled.win"));
        const shownWin = String(await readModel("shown.win"));
        const cursor = Number(await readModel("round.cursor")) || 0;

        if (lifecycle !== "idle") sawRunning = true;

        // 1. Engine's own celebration check on every step.
        expect(
          celebrates,
          `settled.celebrates must stay false at t=${elapsed}ms`,
        ).toBe(false);
        expect(settledWin, `settled.win must stay "0" at t=${elapsed}ms`).toBe(
          "0",
        );
        expect(shownWin, `shown.win must stay "0" at t=${elapsed}ms`).toBe("0");

        // 2. Full rendered page pixel comparison:
        //    (a) Frame-for-frame identity of the reel opening against ordinary loss
        //        (catches any canvas banner/overlay/glow drawn over the moving reels).
        //    (b) Zero changes outside allowed spin regions and zero changes in win readout.
        const framePng = await page.screenshot();
        expect(
          await diffPixelsInsideRect(framePng, ordinaryFrames[i]!, openingBox),
          `quiet loss reel opening must match ordinary loss frame-for-frame at t=${elapsed}ms`,
        ).toBe(0);
        expect(
          await diffPixelsOutsideRects(
            framePng,
            ordinaryFrames[i]!,
            allowedSpinRegions,
          ),
          `no rendered celebration/win/glow pixels outside reels, balance, and buttons at t=${elapsed}ms`,
        ).toBe(0);
        expect(
          await diffPixelsInsideRect(framePng, baselinePagePng, winBox),
          `win readout pixels must stay unchanged at t=${elapsed}ms`,
        ).toBe(0);
        if (sawRunning && (cursor >= 8 || lifecycle === "idle")) {
          if (!reelsRestPng) {
            reelsRestPng = framePng;
          } else {
            expect(
              await diffPixelsInsideRect(framePng, reelsRestPng, openingBox),
              `reel opening must stay completely still with no win banner/boxes after reels rest at t=${elapsed}ms`,
            ).toBe(0);
          }
        }

        await page.clock.runFor(stepMs);
      }

      const domViolations = await page.evaluate(() => {
        const w = Reflect.get(window, "__quietLossDomWatch") as
          | {
              violations: string[];
              scanNow: () => void;
              stop: () => void;
            }
          | undefined;
        w?.scanNow();
        w?.stop();
        return w?.violations ?? [];
      });
      expect(
        domViolations,
        "MutationObserver + per-rAF DOM watcher must see zero celebration overlays, text, or second-look borders on any frame",
      ).toEqual([]);

      expect(sawRunning, "quiet loss round must actually run").toBe(true);
      expect(reelsRestPng).toBeDefined();
      await expect(quietBtn).toBeEnabled();

      // 4. Audio check (before reload, since speakers.ts clears window.startedSounds on navigation):
      //    record actual round audio and verify zero win or celebration sounds started during the round.
      const roundSounds = (await soundsInOrder(page, manifest.sounds)).slice(
        soundsBefore,
      );
      expect(
        roundSounds,
        "quiet loss must record its own spin audio before reload",
      ).toContain("reel-stop");
      expect(
        roundSounds.filter((s) => /win|tick|fanfare|celebrat/i.test(s)),
        `quiet loss must play zero celebratory sounds (played: ${roundSounds.join(", ")})`,
      ).toEqual([]);

      // 5. Reload to verify the calm settled grid matches what was shown at reels rest
      //    (catches even a static canvas celebration drawn in both ordinary and quiet losses).
      await page.clock.resume();
      await page.reload();
      await expect(page.locator(".sl")).toHaveCount(0, { timeout: 10_000 });
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
      await expect(quietBtn).toBeEnabled();
      await holdTime(page);
      await page.clock.runFor(200);
      const reloadedPng = await page.screenshot();
      expect(
        await diffPixelsInsideRect(reloadedPng, reelsRestPng!, openingBox),
        "quiet loss reel opening at rest must match calm reloaded grid with no celebration banner",
      ).toBe(0);

      // 6. Stored round accounting & engine's settledOfRound check.
      const afterLoss = await page.evaluate(() => {
        const key = Object.keys(sessionStorage).find((k) =>
          k.startsWith("mechanaria:standalone:"),
        );
        return key
          ? (JSON.parse(sessionStorage.getItem(key)!) as {
              balance: string;
              lastRound?: {
                bet: string;
                round?: { total: string; wager: string };
              };
            })
          : null;
      });
      expect(afterLoss?.balance).toBe("99900");
      expect(afterLoss?.lastRound?.round?.total).toBe("0");
      const settled = settledOfRound(
        afterLoss!.lastRound!.round!,
        afterLoss!.lastRound!.bet,
      );
      expect(settled["settled.celebrates"]).toBe(false);
      expect(settled["settled.win"]).toBe("0");
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
      await ctx.close();
      await lossServer.stop();
    }
  });

  test("404 on page-host, page-loading, page-borders, or page-chrome stops started systems and shows failure UI", async ({
    browser,
  }) => {
    const staticServer = await serveStatic(standaloneOut);
    const ctx = await browser.newContext({
      viewport: { width: 480, height: 270 },
    });
    const page = await ctx.newPage();
    try {
      const cases = [
        {
          name: "page-host",
          pattern: "**/page-host*.js",
          fallbackAlert: true,
        },
        {
          name: "page-loading",
          pattern: "**/page-loading*.js",
          fallbackAlert: true,
        },
        {
          name: "page-borders",
          pattern: "**/page-borders*.js",
          fallbackAlert: false,
        },
        {
          name: "page-chrome",
          pattern: "**/page-chrome*.js",
          fallbackAlert: false,
        },
      ] as const;

      for (const item of cases) {
        await page.route(item.pattern, async (route) => {
          await route.fulfill({ status: 404, body: "missing" });
        });
        await page.goto(staticServer.url);
        if (item.fallbackAlert) {
          const alert = page.locator('body > [role="alert"]');
          await expect(
            alert,
            `${item.name} must show fallback failure text`,
          ).toBeVisible({ timeout: 5_000 });
          await expect(alert).toContainText("The game cannot start.");
        } else {
          await expect(
            page.locator(".sl.sl-failed"),
            `${item.name} must show loading failure prompt`,
          ).toBeVisible({ timeout: 5_000 });
          await expect(page.locator(".sl-oops p")).toHaveText(
            "The game didn't load.",
          );
          await expect(page.locator(".sl-oops button")).toHaveText("Try again");
        }

        expect(
          await page
            .locator("#ds-bg, #ds-fs, #ds-info-btn, #ds-rounds")
            .count(),
          `${item.name} must tear down page UI`,
        ).toBe(0);
        expect(
          await page.locator(".page-buttons button").count(),
          `${item.name} must stop input buttons`,
        ).toBe(0);

        const beforeState = await page.evaluate(() => {
          const key = Object.keys(sessionStorage).find((k) =>
            k.startsWith("mechanaria:standalone:"),
          );
          return key ? sessionStorage.getItem(key) : null;
        });
        await page.keyboard.press("Space");
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            ),
        );
        const afterState = await page.evaluate(() => {
          const key = Object.keys(sessionStorage).find((k) =>
            k.startsWith("mechanaria:standalone:"),
          );
          return key ? sessionStorage.getItem(key) : null;
        });
        expect(
          afterState,
          `${item.name}: Space must not start a spin after failure`,
        ).toBe(beforeState);

        await page.unroute(item.pattern);
      }
    } finally {
      await ctx.close();
      await staticServer.stop();
    }
  });

  test("404 on page-rounds, standalone-network, standalone.json, or required image stops loader loop, tears down UI, and recovers on Try again", async ({
    browser,
  }) => {
    const staticServer = await serveStatic(standaloneOut);
    const ctx = await browser.newContext({
      viewport: { width: 480, height: 270 },
    });
    const page = await ctx.newPage();
    try {
      const cases = [
        {
          name: "page-rounds",
          pattern: "**/page-rounds*.js",
          fallbackAlert: false,
        },
        {
          name: "standalone-network",
          pattern: "**/standalone-network*.js",
          fallbackAlert: false,
        },
        {
          name: "standalone.json",
          pattern: "**/game/standalone.json",
          fallbackAlert: false,
        },
        {
          name: "required-image",
          pattern: "**/images/pictures/landscape-background.webp",
          fallbackAlert: false,
        },
      ] as const;

      for (const item of cases) {
        await page.route(item.pattern, async (route) => {
          await route.fulfill({ status: 404, body: "missing" });
        });
        await page.goto(staticServer.url);
        await expect(
          page.locator(".sl.sl-failed"),
          `${item.name} must show loading failure prompt`,
        ).toBeVisible({ timeout: 5_000 });
        await expect(page.locator(".sl-oops p")).toHaveText(
          "The game didn't load.",
        );
        await expect(page.locator(".sl-oops button")).toHaveText("Try again");
        if (item.name === "standalone.json") {
          // Point 6a: after failure, loading animation loop must stop (0 mutations).
          const mutations = await page.evaluate(
            () =>
              new Promise<number>((resolve) => {
                const root = document.querySelector(".sl")!;
                let count = 0;
                const obs = new MutationObserver((records) => {
                  count += records.length;
                });
                obs.observe(root, {
                  attributes: true,
                  subtree: true,
                });
                let frames = 0;
                const step = () => {
                  frames += 1;
                  if (frames >= 12) {
                    obs.disconnect();
                    resolve(count);
                  } else {
                    requestAnimationFrame(step);
                  }
                };
                requestAnimationFrame(step);
              }),
          );
          expect(
            mutations,
            "failed loading screen must stop its animation loop (0 DOM changes)",
          ).toBe(0);
        }

        // Everything started before the failure must be stopped: no chrome/borders/rounds
        // left running and no enabled game buttons behind the failure screen.
        expect(
          await page
            .locator("#ds-bg, #ds-fs, #ds-info-btn, #ds-rounds")
            .count(),
          `${item.name} must tear down page UI`,
        ).toBe(0);
        expect(
          await page.locator(".page-buttons button").count(),
          `${item.name} must stop input buttons`,
        ).toBe(0);

        // Pressing Space behind the failure screen must never start a paid spin.
        const beforeState = await page.evaluate(() => {
          const key = Object.keys(sessionStorage).find((k) =>
            k.startsWith("mechanaria:standalone:"),
          );
          return key ? sessionStorage.getItem(key) : null;
        });
        await page.keyboard.press("Space");
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            ),
        );
        const afterState = await page.evaluate(() => {
          const key = Object.keys(sessionStorage).find((k) =>
            k.startsWith("mechanaria:standalone:"),
          );
          return key ? sessionStorage.getItem(key) : null;
        });
        expect(
          afterState,
          `${item.name}: Space must not start a spin after failure`,
        ).toBe(beforeState);

        await page.unroute(item.pattern);
      }

      // Clicking "Try again" after unrouting recovers cleanly, blocks Space until loading
      // finishes, and accepts Space once the loading screen has closed.
      await page.locator(".sl-oops button").click();
      await expect(page.locator(".sl")).toBeVisible({ timeout: 5_000 });
      await page.keyboard.press("Space");
      await expect(page.locator(".sl")).toHaveCount(0, { timeout: 10_000 });
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
      const afterLoad = await page.evaluate(() => {
        const key = Object.keys(sessionStorage).find((k) =>
          k.startsWith("mechanaria:standalone:"),
        );
        return key
          ? (JSON.parse(sessionStorage.getItem(key)!) as {
              lastRound?: unknown;
            })
          : null;
      });
      expect(
        afterLoad?.lastRound,
        "Space during loading must not start a spin",
      ).toBeUndefined();
    } finally {
      await ctx.close();
      await staticServer.stop();
    }
  });

  test("moves recorded-round buttons into the info window when no free space exists, works with keyboard, and stays open while busy", async ({
    browser,
  }) => {
    // Serve a 5-button standalone page with NO info field and loading: false (info window must still exist).
    const baseHtml = await readFile(join(standaloneOut, "index.html"), "utf8");
    const baseStandalone = JSON.parse(
      await readFile(join(standaloneOut, "game/standalone.json"), "utf8"),
    ) as { recordedRounds?: Record<string, unknown> };
    const [lineWin, smallWin] = await Promise.all([
      readFile(join(sampleSixDir, "math/rounds/line-win.json"), "utf8").then(
        (s) => JSON.parse(s) as unknown,
      ),
      readFile(join(sampleSixDir, "math/rounds/small-win.json"), "utf8").then(
        (s) => JSON.parse(s) as unknown,
      ),
    ]);
    const staticServer = await serveStatic(standaloneOut, {
      "index.html": baseHtml.replace(
        /<style id="mechanaria-page-boot"[^>]*>[\s\S]*?<\/style>/,
        "",
      ),
      "game/page.json": JSON.stringify({
        schemaVersion: 1,
        loading: false,
        borders: true,
        fullscreen: true,
        credit: true,
        recordedRounds: [
          { round: "big-win", label: "Big win" },
          { round: "feature", label: "Special win" },
          { round: "line-win", label: "Line win" },
          { round: "small-win", label: "Small win" },
          { round: "loss", label: "Quiet loss" },
        ],
      }),
      "game/standalone.json": JSON.stringify({
        ...baseStandalone,
        recordedRounds: {
          ...baseStandalone.recordedRounds,
          "line-win": lineWin,
          "small-win": smallWin,
        },
      }),
    });
    const ctx = await browser.newContext({
      viewport: { width: 480, height: 270 },
    });
    const page = await ctx.newPage();
    const watcher = watchErrors(page);
    try {
      const sampleScene = readScene(
        JSON.parse(
          await readFile(join(sampleSixDir, "scene/scene.json"), "utf8"),
        ) as unknown,
      );

      await page.goto(staticServer.url);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
        timeout: 30_000,
      });
      // Even with no `info` in page.json, info button & window must exist for recorded rounds.
      await expect(page.locator("#ds-info-btn")).toBeVisible();

      const cases = [
        {
          label: "480x270 notch",
          width: 480,
          height: 270,
          insets: { top: 0, right: 59, bottom: 0, left: 59 },
        },
        {
          label: "270x480 turned",
          width: 270,
          height: 480,
          insets: { top: 59, right: 0, bottom: 34, left: 0 },
        },
        {
          label: "320x568 five buttons",
          width: 320,
          height: 568,
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
        },
        {
          label: "568x320 turned",
          width: 568,
          height: 320,
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
        },
        {
          label: "768x1024",
          width: 768,
          height: 1024,
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
        },
        {
          label: "1024x768 turned",
          width: 1024,
          height: 768,
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
        },
      ] as const;

      for (const vp of cases) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.evaluate((insets) => {
          const root = document.documentElement.style;
          root.setProperty("--ds-safe-top", `${insets.top}px`);
          root.setProperty("--ds-safe-right", `${insets.right}px`);
          root.setProperty("--ds-safe-bottom", `${insets.bottom}px`);
          root.setProperty("--ds-safe-left", `${insets.left}px`);
        }, vp.insets);
        await page.waitForFunction(
          ([w, h]) => window.innerWidth === w && window.innerHeight === h,
          [vp.width, vp.height] as const,
        );

        const boxes = gameBoxesAt(sampleScene, vp.width, vp.height);
        await expect
          .poll(
            () =>
              page.evaluate(
                ({ insets, gameBoxes }) => {
                  const bar =
                    document.querySelector<HTMLElement>("#ds-rounds")!;
                  const inInfo = Boolean(bar.closest("#ds-info-pop"));
                  if (inInfo) {
                    return {
                      outOfSafe: [] as string[],
                      overlaps: [] as string[],
                    };
                  }
                  const vw = window.innerWidth;
                  const vh = window.innerHeight;
                  const r = bar.getBoundingClientRect();
                  const outOfSafe: string[] = [];
                  if (r.top < insets.top - 1) outOfSafe.push(`top ${r.top}`);
                  if (r.left < insets.left - 1)
                    outOfSafe.push(`left ${r.left}`);
                  if (r.right > vw - insets.right + 1)
                    outOfSafe.push(`right ${r.right}`);
                  if (r.bottom > vh - insets.bottom + 1)
                    outOfSafe.push(`bottom ${r.bottom}`);
                  const blocked = [...gameBoxes];
                  for (const sel of ["#ds-fs", "#ds-info-btn", ".sb-credit"]) {
                    const el = document.querySelector<HTMLElement>(sel);
                    if (!el || el.closest("#ds-info-pop")) continue;
                    const cr = el.getBoundingClientRect();
                    blocked.push({
                      id: sel,
                      left: cr.left,
                      top: cr.top,
                      right: cr.right,
                      bottom: cr.bottom,
                    });
                  }
                  const overlaps: string[] = [];
                  for (const g of blocked) {
                    if (
                      r.left < g.right &&
                      r.right > g.left &&
                      r.top < g.bottom &&
                      r.bottom > g.top
                    ) {
                      overlaps.push(g.id);
                    }
                  }
                  return { outOfSafe, overlaps };
                },
                { insets: vp.insets, gameBoxes: boxes },
              ),
            { message: `${vp.label}: must fit safe area with no overlaps` },
          )
          .toEqual({ outOfSafe: [], overlaps: [] });
      }

      // On smallest phone size (320x568 with 5 buttons), buttons live in #ds-info-pop.
      await page.setViewportSize({ width: 320, height: 568 });
      await page.evaluate(() => {
        const root = document.documentElement.style;
        root.removeProperty("--ds-safe-top");
        root.removeProperty("--ds-safe-right");
        root.removeProperty("--ds-safe-bottom");
        root.removeProperty("--ds-safe-left");
      });
      await page.waitForFunction(() =>
        Boolean(document.querySelector("#ds-info-pop #ds-rounds")),
      );

      // Helper: record exact chronological order of #ds-info-pop closing vs round start.
      const startOrderRecorder = () =>
        page.evaluate(() => {
          const events: string[] = [];
          let infoClosedAtRoundSave: boolean | undefined;
          const pop = document.querySelector<HTMLElement>("#ds-info-pop")!;
          const betUpBtn = [
            ...document.querySelectorAll<HTMLButtonElement>(
              ".page-buttons button",
            ),
          ].find((b) => b.textContent?.trim() === "Raise the bet");
          const obs = new MutationObserver((records) => {
            for (const rec of records) {
              if (
                rec.target === pop &&
                (pop.hidden || !pop.classList.contains("ds-open")) &&
                !events.includes("info-closed")
              ) {
                events.push("info-closed");
              }
              if (
                rec.target === betUpBtn &&
                betUpBtn?.getAttribute("aria-disabled") === "true" &&
                !events.includes("bet-disabled")
              ) {
                events.push("bet-disabled");
              }
            }
          });
          obs.observe(pop, {
            attributes: true,
            attributeFilter: ["hidden", "class"],
          });
          if (betUpBtn) {
            obs.observe(betUpBtn, {
              attributes: true,
              attributeFilter: ["aria-disabled"],
            });
          }
          const setItemDesc = Object.getOwnPropertyDescriptor(
            Storage.prototype,
            "setItem",
          );
          const origSetItem =
            typeof setItemDesc?.value === "function"
              ? (setItemDesc.value as (
                  this: Storage,
                  k: string,
                  v: string,
                ) => void)
              : undefined;
          Storage.prototype.setItem = function (
            this: Storage,
            k: string,
            v: string,
          ) {
            if (
              k.startsWith("mechanaria:standalone:") &&
              infoClosedAtRoundSave === undefined
            ) {
              // Capture synchronous DOM visibility of #ds-info-pop at the exact moment the round starts.
              infoClosedAtRoundSave =
                pop.hidden && !pop.classList.contains("ds-open");
            }
            origSetItem?.call(this, k, v);
          };
          Reflect.set(window, "__stopOrderRecorder", () => {
            obs.disconnect();
            if (origSetItem) Storage.prototype.setItem = origSetItem;
            return {
              domOrder: [...events],
              infoClosedAtRoundSave,
            };
          });
        });

      const stopOrderRecorder = () =>
        page.evaluate(() =>
          (
            Reflect.get(window, "__stopOrderRecorder") as () => {
              readonly domOrder: readonly string[];
              readonly infoClosedAtRoundSave: boolean | undefined;
            }
          )(),
        );

      // Keyboard workflow at 360x640: open info window -> focus "Big win" -> press Space.
      // Space must activate the focused recorded-round button (closing the window BEFORE
      // the round starts and playing Big win), never steal Space to play an ordinary spin.
      await page.setViewportSize({ width: 360, height: 640 });
      await page.waitForFunction(() =>
        Boolean(document.querySelector("#ds-info-pop #ds-rounds")),
      );
      const infoBtn = page.locator("#ds-info-btn");
      await infoBtn.focus();
      await page.keyboard.press("Space");
      await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
      const bigWinInInfo = page.locator(
        '#ds-info-pop #ds-rounds button[data-round="big-win"]',
      );
      await bigWinInInfo.focus();
      await expect(bigWinInInfo).toBeFocused();
      await startOrderRecorder();
      await page.keyboard.press("Space");

      // Window must close BEFORE the round starts, and focus returns to #ds-info-btn.
      await expect(page.locator("#ds-info-pop")).toBeHidden();
      await expect(infoBtn).toBeFocused();
      await expect(
        page.getByRole("button", { name: "Raise the bet", exact: true }),
      ).toBeDisabled();
      const spaceOrder = await stopOrderRecorder();
      expect(
        spaceOrder.infoClosedAtRoundSave,
        "info window must already be closed at the instant the round starts",
      ).toBe(true);
      expect(
        spaceOrder.domOrder.indexOf("info-closed"),
        `info window must close before spin starts (order: ${spaceOrder.domOrder.join(" -> ")})`,
      ).toBeGreaterThanOrEqual(0);
      expect(
        spaceOrder.domOrder.indexOf("bet-disabled"),
        `round must leave idle after info window closes (order: ${spaceOrder.domOrder.join(" -> ")})`,
      ).toBeGreaterThan(spaceOrder.domOrder.indexOf("info-closed"));

      // While the round is running, re-opening the info window shows disabled buttons;
      // pressing one does nothing and leaves the info window open.
      await infoBtn.click();
      await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
      const featureInInfo = page.locator(
        '#ds-info-pop #ds-rounds button[data-round="feature"]',
      );
      await expect(featureInInfo).toBeDisabled();
      await featureInInfo.click({ force: true });
      await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.locator("#ds-info-pop")).toBeHidden();

      // Finish the Big win round and confirm exact payout (8x = 800 on bet 100 -> 100700).
      await infoBtn.evaluate((el) => el.blur());
      await page.keyboard.press("Space");
      await expect(bigWinInInfo).toBeEnabled({ timeout: 15_000 });
      const stateAfter = await page.evaluate(() => {
        const key = Object.keys(sessionStorage).find((k) =>
          k.startsWith("mechanaria:standalone:"),
        );
        return key
          ? (JSON.parse(sessionStorage.getItem(key)!) as {
              balance: string;
              lastRound?: { round?: { total: string } };
            })
          : null;
      });
      expect(stateAfter?.balance).toBe("100700");
      expect(stateAfter?.lastRound?.round?.total).toBe("8000000");

      // Also verify Enter at 320x568 closes the window BEFORE the round starts.
      await page.setViewportSize({ width: 320, height: 568 });
      await page.waitForFunction(() =>
        Boolean(document.querySelector("#ds-info-pop #ds-rounds")),
      );
      await infoBtn.focus();
      await page.keyboard.press("Enter");
      await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
      await bigWinInInfo.focus();
      await startOrderRecorder();
      await page.keyboard.press("Enter");
      await expect(page.locator("#ds-info-pop")).toBeHidden();
      await expect(infoBtn).toBeFocused();
      await expect(
        page.getByRole("button", { name: "Raise the bet", exact: true }),
      ).toBeDisabled();
      const enterOrder = await stopOrderRecorder();
      expect(
        enterOrder.infoClosedAtRoundSave,
        "Enter: info window must already be closed at the instant the round starts",
      ).toBe(true);
      expect(
        enterOrder.domOrder.indexOf("info-closed"),
        `Enter: info window must close before spin starts (order: ${enterOrder.domOrder.join(" -> ")})`,
      ).toBeGreaterThanOrEqual(0);
      expect(
        enterOrder.domOrder.indexOf("bet-disabled"),
        `Enter: round must leave idle after info window closes (order: ${enterOrder.domOrder.join(" -> ")})`,
      ).toBeGreaterThan(enterOrder.domOrder.indexOf("info-closed"));
      await infoBtn.evaluate((el) => el.blur());
      await page.keyboard.press("Space");
      await expect(bigWinInInfo).toBeEnabled({ timeout: 15_000 });
      const stateAfterEnter = await page.evaluate(() => {
        const key = Object.keys(sessionStorage).find((k) =>
          k.startsWith("mechanaria:standalone:"),
        );
        return key
          ? (JSON.parse(sessionStorage.getItem(key)!) as {
              balance: string;
              lastRound?: { round?: { total: string } };
            })
          : null;
      });
      expect(stateAfterEnter?.balance).toBe("101400");
      expect(stateAfterEnter?.lastRound?.round?.total).toBe("8000000");
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
      await ctx.close();
      await staticServer.stop();
    }
  });

  test("refusing sessionStorage logs one warning, zero console errors, and keeps playing in memory", async ({
    browser,
  }) => {
    const staticServer = await serveStatic(standaloneOut);
    const ctx = await browser.newContext({
      viewport: { width: 480, height: 270 },
    });
    const page = await ctx.newPage();
    const warnings: string[] = [];
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "warning" && !msg.text().includes("GL Driver Message"))
        warnings.push(msg.text());
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    try {
      await page.addInitScript(() => {
        Storage.prototype.setItem = function () {
          throw new DOMException("QuotaExceededError", "QuotaExceededError");
        };
      });
      await page.clock.install();
      await page.goto(staticServer.url);
      await page.clock.runFor(4000);
      await expect(page.locator(".sl")).toHaveCount(0);
      const raise = page.getByRole("button", {
        name: "Raise the bet",
        exact: true,
      });
      await expect(raise).toBeEnabled();

      // Play two full spins cleanly in memory with throwing sessionStorage.
      for (let i = 0; i < 2; i += 1) {
        await page.keyboard.press("Space");
        await page.clock.runFor(100);
        await expect(raise).toBeDisabled();
        await page.keyboard.press("Space");
        for (let step = 0; step < 30; step += 1) {
          if (await raise.isEnabled()) break;
          await page.clock.runFor(200);
        }
        await expect(raise).toBeEnabled();
      }

      expect(
        errors,
        "refusing sessionStorage must produce zero console errors",
      ).toEqual([]);
      expect(
        warnings.length,
        `refusing sessionStorage must warn exactly once (got: ${warnings.join(" | ")})`,
      ).toBe(1);
    } finally {
      await ctx.close();
      await staticServer.stop();
    }
  });
});
