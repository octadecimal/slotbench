import { execFile, spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { createServer as vite } from "vite";
import { copyGame } from "./game-folder.ts";
import { createServer, freePort } from "./server.ts";
import { drawLess, holdTime, startRound } from "./time.ts";
import type {} from "../src/speed-probe.ts";

const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);
const clientRoot = fileURLToPath(new URL("../", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const sampleSixSource = resolve(repoRoot, "libs/mechanaria/games/sample-six");
const ansiPattern = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

let workerViteCache: string;
let temp: string;
let serverPort: string;
let server: ReturnType<typeof createServer>;

test.beforeAll(async ({ browserName }, info) => {
  void browserName;
  workerViteCache = await mkdtemp(
    join(tmpdir(), `mechanaria-speed-vite-w${info.workerIndex}-`),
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
  temp = await mkdtemp(join(tmpdir(), "mechanaria-speed-"));
});

test.afterEach(async () => {
  await server.end();
  await rm(temp, { recursive: true, force: true });
});

async function startClient(folder: string, portForServer = serverPort) {
  const prevGame = process.env.MECHANARIA_GAME;
  const prevPort = process.env.MECHANARIA_SERVER_PORT;
  process.env.MECHANARIA_GAME = folder;
  process.env.MECHANARIA_SERVER_PORT = portForServer;
  try {
    const dev = await vite({
      configFile,
      cacheDir: workerViteCache,
      server: { port: 0, watch: null, hmr: false },
    });
    await dev.listen(0);
    const addr = dev.httpServer?.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    return { dev, url: `http://127.0.0.1:${port}/` };
  } finally {
    if (prevGame === undefined) delete process.env.MECHANARIA_GAME;
    else process.env.MECHANARIA_GAME = prevGame;
    if (prevPort === undefined) delete process.env.MECHANARIA_SERVER_PORT;
    else process.env.MECHANARIA_SERVER_PORT = prevPort;
  }
}

function startCheckServer(folder: string, port: string, dataDir: string) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env["NODE_ENV"];
  const proc = spawn(
    process.execPath,
    [
      resolve(repoRoot, "apps/mechanaria/server/src/main.ts"),
      "--game",
      folder,
      "--data",
      dataDir,
      "--port",
      port,
      "--check",
    ],
    { cwd: repoRoot, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  const ready = new Promise<void>((res, rej) => {
    let out = "";
    const cleanup = () => {
      clearTimeout(timer);
      proc.stdout.off("data", onData);
      proc.stderr.off("data", onData);
      proc.off("exit", onExit);
      proc.off("error", onError);
    };
    const timer = setTimeout(() => {
      cleanup();
      rej(new Error(`Server timeout:\n${out}`));
    }, 15_000);
    const onData = (chunk: Buffer) => {
      out += chunk.toString();
      if (/http:\/\/127\.0\.0\.1:/.test(out.replace(ansiPattern, ""))) {
        cleanup();
        res();
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      rej(
        new Error(
          `Server exited before listening (code=${String(code)}, signal=${String(signal)}):\n${out}`,
        ),
      );
    };
    const onError = (error: Error) => {
      cleanup();
      rej(new Error(`Server failed to start: ${error.message}\n${out}`));
    };
    proc.stdout.on("data", onData);
    proc.stderr.on("data", onData);
    proc.once("exit", onExit);
    proc.once("error", onError);
  });
  return {
    ready,
    async stop() {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill();
        await new Promise((r) => setTimeout(r, 200));
      }
    },
  };
}

async function waitForProbe(page: Page) {
  await page.waitForFunction(() => Boolean(window.__mechanariaSpeedProbe));
  await page.evaluate(() => window.__mechanariaSpeedProbe!.waitForIdle(10_000));
}

/** Compares two PNG screenshots at 64x64 using the page's 2D canvas. */
async function comparePngPixels(page: Page, pngA: Buffer, pngB: Buffer) {
  const b64A = pngA.toString("base64");
  const b64B = pngB.toString("base64");
  return await page.evaluate(
    async ({ a, b }) => {
      const load = async (b64: string) => {
        const res = await fetch(`data:image/png;base64,${b64}`);
        const bmp = await createImageBitmap(await res.blob());
        const c = document.createElement("canvas");
        c.width = 64;
        c.height = 64;
        const ctx = c.getContext("2d")!;
        ctx.drawImage(bmp, 0, 0, 64, 64);
        bmp.close();
        return ctx.getImageData(0, 0, 64, 64).data;
      };
      const da = await load(a);
      const db = await load(b);
      let sumDiff = 0;
      let nonBlackB = 0;
      const pixels = 64 * 64;
      for (let i = 0; i < da.length; i += 4) {
        sumDiff +=
          (Math.abs(da[i]! - db[i]!) +
            Math.abs(da[i + 1]! - db[i + 1]!) +
            Math.abs(da[i + 2]! - db[i + 2]!)) /
          3;
        if (db[i]! + db[i + 1]! + db[i + 2]! > 30) nonBlackB++;
      }
      return {
        meanAbsDiff: sumDiff / pixels,
        nonBlackRatioB: nonBlackB / pixels,
      };
    },
    { a: b64A, b: b64B },
  );
}

/** Verifies `?check` report text has expected moments in order, due counts, and a fitting verdict. */
function assertCheckReportFits(
  text: string,
  expectedLayout: "portrait" | "landscape",
  expectedMoments: readonly string[],
) {
  const header =
    /^Check (passed|too slow) \((portrait|landscape), screen (\d+) Hz, target (\d+) fps\)/m.exec(
      text,
    );
  expect(header, `header in:\n${text}`).not.toBeNull();
  const verdict = header![1]!;
  expect(header![2]).toBe(expectedLayout);
  const screenHz = Number(header![3]);
  const targetFps = Number(header![4]);
  const minAllowedHalfSec =
    Math.floor((500 * targetFps) / 1000) - (screenHz <= 63 ? 1 : 0);

  const effectiveFps = Math.min(screenHz, targetFps);
  const momentLines = [
    ...text.matchAll(
      /^([a-z-]+): (\d+)\/0\.5s \((\d+) fps, (\d+)\/(\d+) drawn\)/gm,
    ),
  ];
  expect(momentLines.map((m) => m[1])).toEqual(expectedMoments);
  let allMomentsOk = true;
  for (const m of momentLines) {
    const name = m[1]!;
    const worstDraws = Number(m[2]);
    const drawn = Number(m[4]);
    const expected = Number(m[5]);
    const minDue =
      name === "spin" || name === "next-spin"
        ? Math.floor(0.8 * effectiveFps)
        : Math.floor(2.0 * effectiveFps);
    expect(expected, `due pictures for ${name}`).toBeGreaterThanOrEqual(minDue);
    expect(drawn, `drawn pictures for ${name}`).toBeGreaterThan(0);
    expect(drawn, `drawn <= due for ${name}`).toBeLessThanOrEqual(expected);
    if (worstDraws < minAllowedHalfSec) allMomentsOk = false;
  }

  const restMatch =
    /^Rest: (\d+) draws\/5s \| Sharpness: ([0-9.]+) -> ([0-9.]+)/m.exec(text);
  expect(restMatch, `rest/sharpness line in:\n${text}`).not.toBeNull();
  const restDraws = Number(restMatch![1]);
  const startSharp = Number(restMatch![2]);
  const endSharp = Number(restMatch![3]);

  const shouldPass =
    allMomentsOk &&
    restDraws === 0 &&
    endSharp >= startSharp - 1e-4 &&
    !text.includes("[disturbed x3]");
  expect(verdict).toBe(shouldPass ? "passed" : "too slow");
}

test("enforces phone sharpness and point limits at density 3.5 and lazy-loads ?fps and ?check", async ({
  browser,
}) => {
  const folder = await copyGame(temp);
  await server.start({ rounds: "loss" });
  const { dev, url } = await startClient(folder);
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3.5,
    hasTouch: true,
    isMobile: true,
  });
  const page = await ctx.newPage();
  const requested: string[] = [];
  page.on("request", (req) => requested.push(req.url()));
  try {
    await page.goto(url);
    await expect(
      page.getByRole("button", { name: "Spin", exact: true }),
    ).toBeEnabled();

    expect(
      requested.some(
        (u) =>
          u.includes("fps-overlay") ||
          u.includes("check-overlay") ||
          u.includes("speed-probe") ||
          u.includes("yardstick-page"),
      ),
    ).toBe(false);
    await expect(page.locator("#mechanaria-fps")).toHaveCount(0);
    await expect(page.locator("#mechanaria-check-result")).toHaveCount(0);

    const canvasPixels = await page.evaluate(() => {
      const c = document.querySelector("canvas");
      return c ? c.width * c.height : 0;
    });
    expect(canvasPixels).toBeGreaterThan(0);
    expect(canvasPixels).toBeLessThanOrEqual(1_750_100);

    // ?fps lazy-loads the overlay
    await page.goto(`${url}?fps`);
    await expect(page.locator("#mechanaria-fps")).toBeVisible();
    await expect(page.locator("#mechanaria-fps")).toContainText("sharpness");
  } finally {
    await ctx.close();
    await dev.close();
  }
});

test("D2: built engine bundle does not include the yardstick code", async () => {
  const outDir = join(temp, "built");
  await promisify(execFile)(
    process.execPath,
    [join(clientRoot, "build-game.mjs")],
    {
      cwd: clientRoot,
      env: {
        ...process.env,
        MECHANARIA_GAME: resolve(
          repoRoot,
          "libs/mechanaria/games/pocket-lines",
        ),
        MECHANARIA_OUT: outDir,
      },
    },
  );
  const assetsDir = join(outDir, "assets");
  const files = await readdir(assetsDir);
  const engineFile = files.find((f) => /^engine-.*\.js$/.test(f));
  const yardstickFile = files.find((f) => /^yardstick-page-.*\.js$/.test(f));
  expect(engineFile).toBeDefined();
  expect(yardstickFile).toBeDefined();

  const engineJs = await readFile(join(assetsDir, engineFile!), "utf8");
  const yardstickJs = await readFile(join(assetsDir, yardstickFile!), "utf8");
  expect(engineJs).not.toContain("UNMASKED_RENDERER_WEBGL");
  expect(engineJs).not.toContain("__mechanariaYardstick");
  expect(yardstickJs).toContain("UNMASKED_RENDERER_WEBGL");
  expect(yardstickJs).toContain("__mechanariaYardstick");
});

test("?check refuses to place bets against a server without --check and Play the game link opens a playable game", async ({
  page,
}) => {
  const folder = await copyGame(temp);
  await server.start({ rounds: "loss" });
  const { dev, url } = await startClient(folder);
  let spinRequests = 0;
  page.on("request", (req) => {
    if (new URL(req.url()).pathname === "/api/spin") spinRequests++;
  });
  try {
    await page.goto(`${url}?check&fps`);
    const result = page.locator("#mechanaria-check-result");
    await expect(result).toBeVisible();
    await expect(result).toContainText("Check refused");
    await expect(result).toContainText("No bets were placed");
    await expect(result).toContainText("This page only checks the speed.");
    expect(spinRequests).toBe(0);

    const playLink = result.getByRole("link", { name: "Play the game" });
    await expect(playLink).toBeVisible();
    const linkBox = await playLink.boundingBox();
    expect(linkBox).not.toBeNull();
    expect(linkBox!.height).toBeGreaterThanOrEqual(44);
    await playLink.focus();
    await expect(playLink).toBeFocused();

    // Following the link drops `check`, keeps `fps`, and lands on a playable game where a spin starts.
    await Promise.all([page.waitForNavigation(), page.keyboard.press("Enter")]);
    const nextUrl = new URL(page.url());
    expect(nextUrl.searchParams.has("check")).toBe(false);
    expect(nextUrl.searchParams.has("fps")).toBe(true);
    await expect(
      page.getByRole("button", { name: "Spin", exact: true }),
    ).toBeEnabled();
    await page.keyboard.press("Space");
    await expect.poll(() => spinRequests).toBe(1);
  } finally {
    await dev.close();
  }
});

test("F1 + F2: ?check runs twice on a --check preview (portrait and landscape) with exact moments and fitting verdict", async ({
  browser,
}) => {
  const folder = await copyGame(temp);
  const checkPort = await freePort();
  const checkSrv = startCheckServer(
    folder,
    checkPort,
    join(temp, "check-data"),
  );
  await checkSrv.ready;
  const { dev, url } = await startClient(folder, checkPort);
  try {
    for (const view of [
      { label: "portrait" as const, width: 225, height: 400 },
      { label: "landscape" as const, width: 400, height: 225 },
    ]) {
      const ctx = await browser.newContext({
        viewport: { width: view.width, height: view.height },
      });
      const page = await ctx.newPage();
      const spinTotals: string[] = [];
      const requestedRounds: (string | undefined)[] = [];
      let normalSpinCalls = 0;
      let inflightApi = 0;
      page.on("request", (req) => {
        const path = new URL(req.url()).pathname;
        if (path === "/api/spin") normalSpinCalls++;
        if (path === "/api/check/spin") {
          requestedRounds.push(req.headers()["x-mechanaria-check-round"]);
        }
        if (path.startsWith("/api/")) inflightApi++;
      });
      page.on("requestfinished", (req) => {
        if (new URL(req.url()).pathname.startsWith("/api/")) {
          inflightApi = Math.max(0, inflightApi - 1);
        }
      });
      page.on("requestfailed", (req) => {
        if (new URL(req.url()).pathname.startsWith("/api/")) {
          inflightApi = Math.max(0, inflightApi - 1);
        }
      });
      page.on("response", async (res) => {
        if (new URL(res.url()).pathname === "/api/check/spin" && res.ok()) {
          const json = (await res.json()) as {
            readonly round?: { readonly total?: string };
          };
          if (json.round?.total !== undefined) {
            spinTotals.push(json.round.total);
          }
        }
      });
      await page.clock.install();
      // Only the steps below move the page's clock. Left running, it would also run while
      // a slow answer is on its way, and the page would ask for the round again.
      await page.clock.pauseAt(Date.now() + 1_000);
      await drawLess(page);
      await page.goto(`${url}?check`);
      const result = page.locator("#mechanaria-check-result");
      // Wait for initial API calls and state before stepping held time (F1).
      await expect.poll(() => inflightApi).toBe(0);
      await expect(result).toContainText(/Measuring screen rate|Running check/);
      let pressedSpaceDuringRest = false;
      for (let i = 0; i < 120; i++) {
        await expect.poll(() => inflightApi).toBe(0);
        const text = (await result.textContent()) ?? "";
        if (text.includes("Check passed") || text.includes("Check too slow")) {
          break;
        }
        // Fault 4: pressing Space during `?check` rest must do nothing and not shift rounds.
        if (!pressedSpaceDuringRest && text.includes("Running check: rest")) {
          pressedSpaceDuringRest = true;
          await page.keyboard.press("Space");
          await page.clock.runFor(200);
          expect(requestedRounds).toEqual([]);
        }
        await page.clock.runFor(500);
      }
      expect(pressedSpaceDuringRest).toBe(true);
      const finalText = (await result.textContent()) ?? "";
      assertCheckReportFits(finalText, view.label, [
        "spin",
        "largest-win",
        "next-spin",
      ]);
      expect(finalText).toContain("big-win: left out");
      expect(normalSpinCalls).toBe(0);
      expect(requestedRounds).toEqual(["loss", "largest-win", "loss"]);
      expect(spinTotals).toEqual(["0", "4000000", "0"]);
      await ctx.close();
    }
  } finally {
    await dev.close();
    await checkSrv.stop();
  }
});

test("C1: ?check places no spin if the --check server is swapped for a normal server mid-run", async ({
  page,
}) => {
  const folder = await copyGame(temp);
  const swapPort = await freePort();
  const checkSrv = startCheckServer(folder, swapPort, join(temp, "swap-check"));
  await checkSrv.ready;
  const normalSrv = createServer(swapPort);
  const { dev, url } = await startClient(folder, swapPort);
  let normalSpins = 0;
  page.on("request", (req) => {
    if (new URL(req.url()).pathname === "/api/spin") normalSpins++;
  });
  try {
    await page.clock.install();
    await drawLess(page);
    await page.goto(`${url}?check`);
    const result = page.locator("#mechanaria-check-result");
    await expect(result).toContainText(/Measuring screen rate|Running check/);
    for (let i = 0; i < 10; i++) {
      const text = (await result.textContent()) ?? "";
      if (text.includes("Running check: rest")) break;
      await page.clock.runFor(250);
    }
    await expect(result).toContainText(/Running check: rest/);

    // Swap the --check server for a normal server on the same port while ?check waits.
    await checkSrv.stop();
    await normalSrv.start({ rounds: "loss" });

    // Advance past the 5 s rest wait so ?check attempts its first spin against the normal server.
    await page.clock.runFor(5100);
    await expect(result).toContainText("Check refused", { timeout: 15_000 });
    await expect(result).toContainText("No bets were placed");
    expect(normalSpins).toBe(0);
    expect(normalSrv.opened()).toBe(0);
  } finally {
    await dev.close();
    await checkSrv.stop();
    await normalSrv.end();
  }
});

test("E: ?check result for Sample Six stays completely inside 390x844 and 892x412 and is readable", async ({
  browser,
}) => {
  const folder = sampleSixSource;
  const checkPort = await freePort();
  const checkSrv = startCheckServer(
    folder,
    checkPort,
    join(temp, "sample-six-check"),
  );
  await checkSrv.ready;
  const { dev, url } = await startClient(folder, checkPort);
  // Play the full check once in a small viewport, then verify bounds & readability at
  // both target phone viewports (390x844 portrait and 892x412 landscape).
  const ctx = await browser.newContext({
    viewport: { width: 225, height: 400 },
    deviceScaleFactor: 1,
    hasTouch: true,
    isMobile: true,
  });
  const page = await ctx.newPage();
  let inflightApi = 0;
  page.on("request", (req) => {
    if (new URL(req.url()).pathname.startsWith("/api/")) inflightApi++;
  });
  page.on("requestfinished", (req) => {
    if (new URL(req.url()).pathname.startsWith("/api/")) {
      inflightApi = Math.max(0, inflightApi - 1);
    }
  });
  page.on("requestfailed", (req) => {
    if (new URL(req.url()).pathname.startsWith("/api/")) {
      inflightApi = Math.max(0, inflightApi - 1);
    }
  });
  try {
    await page.clock.install();
    await drawLess(page);
    await page.goto(`${url}?check`);
    const result = page.locator("#mechanaria-check-result");
    await expect.poll(() => inflightApi).toBe(0);
    await expect(result).toContainText(/Measuring screen rate|Running check/);
    for (let i = 0; i < 160; i++) {
      await expect.poll(() => inflightApi).toBe(0);
      const text = (await result.textContent()) ?? "";
      if (text.includes("Check passed") || text.includes("Check too slow")) {
        break;
      }
      await page.clock.runFor(500);
    }

    const finalText = (await result.textContent()) ?? "";
    assertCheckReportFits(finalText, "portrait", [
      "spin",
      "big-win",
      "special-win",
      "next-spin",
    ]);
    expect(finalText).toContain("This page only checks the speed.");

    const playLink = result.getByRole("link", { name: "Play the game" });
    for (const view of [
      { width: 390, height: 844 },
      { width: 892, height: 412 },
    ]) {
      await page.setViewportSize(view);
      const box = await result.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(view.width + 0.5);
      expect(box!.y + box!.height).toBeLessThanOrEqual(view.height + 0.5);

      const linkBox = await playLink.boundingBox();
      expect(linkBox).not.toBeNull();
      expect(linkBox!.height).toBeGreaterThanOrEqual(44);
      expect(linkBox!.x).toBeGreaterThanOrEqual(0);
      expect(linkBox!.y).toBeGreaterThanOrEqual(0);
      expect(linkBox!.x + linkBox!.width).toBeLessThanOrEqual(view.width + 0.5);
      expect(linkBox!.y + linkBox!.height).toBeLessThanOrEqual(
        view.height + 0.5,
      );

      const layoutInfo = await result.evaluate((el) => ({
        fontSize: Number.parseFloat(getComputedStyle(el).fontSize),
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      }));
      expect(layoutInfo.fontSize).toBeGreaterThanOrEqual(11);
      expect(layoutInfo.scrollWidth).toBeLessThanOrEqual(
        layoutInfo.clientWidth + 1,
      );
      expect(layoutInfo.scrollHeight).toBeLessThanOrEqual(
        layoutInfo.clientHeight + 1,
      );
    }

    // Keyboard activation of "Play the game" leaves `?check` and lands on a playable game where a spin starts.
    let normalSpins = 0;
    page.on("request", (req) => {
      if (new URL(req.url()).pathname === "/api/spin") normalSpins++;
    });
    await playLink.focus();
    await expect(playLink).toBeFocused();
    await page.clock.resume();
    await Promise.all([page.waitForNavigation(), page.keyboard.press("Enter")]);
    expect(new URL(page.url()).searchParams.has("check")).toBe(false);
    await expect(
      page.getByRole("button", { name: "Spin", exact: true }),
    ).toBeEnabled();
    await page.keyboard.press("Space");
    await expect.poll(() => normalSpins).toBe(1);
  } finally {
    await ctx.close();
    await dev.close();
    await checkSrv.stop();
  }
});

test("hidden for 2 s during screen-rate measurement restarts cleanly and reports 60 Hz passed", async ({
  browser,
}) => {
  const folder = await copyGame(temp);
  const checkPort = await freePort();
  const checkSrv = startCheckServer(
    folder,
    checkPort,
    join(temp, "hidden-rate-check"),
  );
  await checkSrv.ready;
  const { dev, url } = await startClient(folder, checkPort);
  const ctx = await browser.newContext({
    viewport: { width: 200, height: 120 },
    deviceScaleFactor: 1,
  });
  const page = await ctx.newPage();
  let inflightApi = 0;
  page.on("request", (req) => {
    if (new URL(req.url()).pathname.startsWith("/api/")) inflightApi++;
  });
  page.on("requestfinished", (req) => {
    if (new URL(req.url()).pathname.startsWith("/api/")) {
      inflightApi = Math.max(0, inflightApi - 1);
    }
  });
  page.on("requestfailed", (req) => {
    if (new URL(req.url()).pathname.startsWith("/api/")) {
      inflightApi = Math.max(0, inflightApi - 1);
    }
  });
  try {
    await page.clock.install();
    // Exact 60 Hz animation frames (16.6667 ms steps) using the held clock.
    await page.addInitScript(() => {
      const step = 1000 / 60;
      let tick = 0;
      let origin = -1;
      let frameCbs: ((t: number) => void)[] = [];
      let timer: number | undefined;
      let nextId = 1;
      const active = new Map<number, (t: number) => void>();
      const schedule = () => {
        if (timer !== undefined) return;
        const now = performance.now();
        if (origin < 0) {
          origin = now;
          tick = 0;
        }
        tick++;
        const delay = Math.max(1, origin + tick * step - now);
        timer = window.setTimeout(() => {
          timer = undefined;
          const batch = frameCbs;
          frameCbs = [];
          const t = performance.now();
          for (const cb of batch) cb(t);
        }, delay);
      };
      window.requestAnimationFrame = (cb) => {
        const id = nextId++;
        active.set(id, cb);
        frameCbs.push((t) => {
          if (active.delete(id)) cb(t);
        });
        schedule();
        return id;
      };
      window.cancelAnimationFrame = (id) => {
        active.delete(id);
      };
    });
    await page.goto(`${url}?check`);
    const result = page.locator("#mechanaria-check-result");
    await expect(result).toContainText("Measuring screen rate");

    // Let 1 picture run, then hide for 2 full seconds right after the first picture.
    await page.clock.runFor(20);
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.clock.runFor(2000);
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => false,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });

    // Step the rest of the check at exact 60 Hz until it finishes.
    for (let i = 0; i < 160; i++) {
      await expect.poll(() => inflightApi).toBe(0);
      const text = (await result.textContent()) ?? "";
      if (
        text.includes("Check passed") ||
        text.includes("Check too slow") ||
        text.includes("Check no judgement")
      ) {
        break;
      }
      await page.clock.runFor(500);
    }

    const finalText = (await result.textContent()) ?? "";
    expect(finalText).toContain("Check passed");
    expect(finalText).toContain("screen 60 Hz");
    expect(finalText).toContain("This page only checks the speed.");
  } finally {
    await ctx.close();
    await dev.close();
    await checkSrv.stop();
  }
});

test("F4 + B2: hidden page draws nothing for 5 s, returns with rendered reels unjumped, and ?fps does not drop to 0", async ({
  page,
}) => {
  const folder = await copyGame(temp);
  await server.start({ rounds: "loss,loss" });
  const { dev, url } = await startClient(folder);
  try {
    // Small, because a machine without a graphics card draws every picture of two rounds here.
    await page.setViewportSize({ width: 480, height: 270 });
    await page.clock.install();
    await page.goto(`${url}?speed-probe&fps`);
    await waitForProbe(page);
    await holdTime(page);

    // Play the first identical loss round uninterrupted to capture the exact expected settled frame.
    await startRound(page);
    await page.clock.runFor(3000);
    await expect
      .poll(() =>
        page.evaluate(() => window.__mechanariaSpeedProbe!.lifecycle()),
      )
      .toBe("idle");
    const expectedSettled = await page.locator("canvas").screenshot();

    // Start the second identical loss round, advance 250 ms into the spin, and confirm reels moved.
    await startRound(page);
    await page.clock.runFor(250);
    const midSpinBeforeHide = await page.locator("canvas").screenshot();
    const diffSpin = await comparePngPixels(
      page,
      expectedSettled,
      midSpinBeforeHide,
    );
    expect(diffSpin.meanAbsDiff).toBeGreaterThan(2);

    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
      window.__mechanariaSpeedProbe!.resetMeter();
    });

    // Advance 5 s while hidden; nothing may be drawn.
    await page.clock.runFor(5000);
    const snap = await page.evaluate(() =>
      window.__mechanariaSpeedProbe!.snapshotMeter(),
    );
    expect(snap.totalDraws).toBe(0);
    expect(snap.hiddenDuring).toBe(true);

    // Coming back from hidden renders the exact settled scene in place (not blank, not shifted off-center)
    // and ?fps never shows lowest 0.
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => false,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.clock.runFor(32);
    const afterReturn = await page.locator("canvas").screenshot();
    const returnCheck = await comparePngPixels(
      page,
      expectedSettled,
      afterReturn,
    );
    expect(returnCheck.nonBlackRatioB).toBeGreaterThan(0.5);
    expect(returnCheck.meanAbsDiff).toBeLessThan(2.5);
    const movedFromMidSpin = await comparePngPixels(
      page,
      midSpinBeforeHide,
      afterReturn,
    );
    expect(movedFromMidSpin.meanAbsDiff).toBeGreaterThan(2);

    const fpsText = (await page.locator("#mechanaria-fps").textContent()) ?? "";
    expect(fpsText).not.toContain("lowest 0");
  } finally {
    await dev.close();
  }
});

async function captureAtRate(
  browser: Browser,
  url: string,
  hz: number,
  timesMs: readonly [number, ...number[]],
): Promise<Buffer[]> {
  const ctx = await browser.newContext({
    viewport: { width: 480, height: 270 },
  });
  const page = await ctx.newPage();
  try {
    await page.clock.install({ time: 1_700_000_000_000 });
    await page.addInitScript((rate: number) => {
      const step = 1000 / rate;
      let origin = -1;
      let tick = 0;
      let frameCbs: ((t: number) => void)[] = [];
      let pendingTimer: number | undefined;
      let nextId = 1;
      const active = new Map<number, (t: number) => void>();
      const schedule = () => {
        if (pendingTimer !== undefined) return;
        const now = performance.now();
        if (origin < 0) {
          origin = now;
          tick = 0;
        }
        tick++;
        const target = origin + Math.round(tick * step);
        const delay = Math.max(1, target - now);
        pendingTimer = window.setTimeout(() => {
          pendingTimer = undefined;
          const batch = frameCbs;
          frameCbs = [];
          const t = performance.now();
          for (const cb of batch) cb(t);
        }, delay);
      };
      window.requestAnimationFrame = (cb) => {
        const id = nextId++;
        active.set(id, cb);
        frameCbs.push((t) => {
          if (active.delete(id)) cb(t);
        });
        schedule();
        return id;
      };
      window.cancelAnimationFrame = (id) => {
        active.delete(id);
      };
      // Counts the pictures from this moment on: after the jump of the held clock they would
      // otherwise come every millisecond, at any rate.
      Reflect.set(window, "restartFrames", () => {
        window.clearTimeout(pendingTimer);
        pendingTimer = undefined;
        origin = -1;
        if (frameCbs.length > 0) schedule();
      });
    }, hz);
    await page.goto(url);
    await expect(
      page.getByRole("button", { name: "Spin", exact: true }),
    ).toBeEnabled();
    await expect(page.locator(".sl")).toHaveCount(0);
    await page.clock.pauseAt(1_700_000_060_000);
    // Restart idle breathing at the exact paused clock so 60/120/144 Hz runs share the same phase.
    await page.addScriptTag({
      type: "module",
      content: 'import { game } from "/src/index.ts"; window.__srGame = game;',
    });
    await page.waitForFunction(() => "__srGame" in window);
    await page.evaluate(() => {
      (
        window as { __srGame?: { stage: { snap: () => void } } }
      ).__srGame?.stage.snap();
      (Reflect.get(window, "restartFrames") as () => void)();
    });
    await startRound(page);

    // Step through the time before the capture at exact `hz` ticks without paying
    // for intermediate SwiftShader WebGL renders, then unhide for the 50 ms before the
    // first picture that is compared.
    const leadHiddenMs = timesMs[0] - 50;
    const setHidden = (next: boolean) =>
      page.evaluate((value) => {
        Object.defineProperty(document, "hidden", {
          configurable: true,
          get: () => value,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      }, next);
    await setHidden(true);
    await page.clock.runFor(leadHiddenMs);
    await setHidden(false);
    const canvas = page.locator("canvas");
    const shots: Buffer[] = [];
    let atMs = leadHiddenMs;
    for (const timeMs of timesMs) {
      await page.clock.runFor(timeMs - atMs);
      atMs = timeMs;
      // The clock is held, so the picture stands still. The browser may show the last one a moment later.
      let shot = await canvas.screenshot();
      await expect(async () => {
        const next = await canvas.screenshot();
        const still = next.equals(shot);
        shot = next;
        expect(still).toBe(true);
      }).toPass();
      shots.push(shot);
    }
    return shots;
  } finally {
    await ctx.close();
  }
}

/** Pixels that differ clearly, beyond the rounding of a soft edge. */
async function clearlyDifferent(a: Buffer, b: Buffer): Promise<number> {
  const [left, right] = await Promise.all(
    [a, b].map((png) => sharp(png).removeAlpha().raw().toBuffer()),
  );
  if (!left || !right || left.length !== right.length) return Infinity;
  let count = 0;
  for (let i = 0; i < left.length; i += 3) {
    const differs = [0, 1, 2].some(
      (channel) =>
        Math.abs((left[i + channel] ?? 0) - (right[i + channel] ?? 0)) > 8,
    );
    if (differs) count++;
  }
  return count;
}

for (const gameCase of [
  // The moment of the win that is compared. Pocket Lines shows all its wins at once, so its fast
  // sparkles are still flying at 2.72 s, where a picture 1.4 ms off already differs too much.
  {
    name: "Pocket Lines",
    folder: () => copyGame(temp),
    round: "largest-win",
    atMs: 3000,
  },
  {
    name: "Sample Six",
    atMs: 2720,
    folder: () => Promise.resolve(sampleSixSource),
    round: "big-win",
  },
]) {
  for (const otherHz of [120, 144] as const) {
    const capturePair = async (
      browser: Browser,
      timesAt60: readonly [number, ...number[]],
      timesAtOther: readonly [number, ...number[]],
    ) => {
      const folder = await gameCase.folder();
      const port = await freePort();
      const srv = createServer(port);
      await srv.start({
        game: folder,
        rounds: `${gameCase.round},${gameCase.round}`,
      });
      const { dev, url } = await startClient(folder, port);
      try {
        return {
          at60: await captureAtRate(browser, url, 60, timesAt60),
          atOther: await captureAtRate(browser, url, otherHz, timesAtOther),
        };
      } finally {
        await dev.close();
        await srv.end();
      }
    };

    test(`F5: same picture at 60 and ${otherHz} Hz during spin (${gameCase.name})`, async ({
      browser,
    }) => {
      // 250 ms is a whole number of pictures at each rate.
      const { at60, atOther } = await capturePair(browser, [250], [250]);
      expect(atOther[0]?.equals(at60[0] ?? Buffer.alloc(0))).toBe(true);
    });

    // A win starts with the first picture after the reels stop, so at 60 Hz it runs later than at
    // a faster rate, by less than one picture (16.7 ms).
    test(`F5: same win within one picture at 60 and ${otherHz} Hz (${gameCase.name})`, async ({
      browser,
    }) => {
      const { at60, atOther } = await capturePair(
        browser,
        [gameCase.atMs],
        [
          gameCase.atMs - 40,
          gameCase.atMs - 16,
          gameCase.atMs - 12,
          gameCase.atMs - 8,
          gameCase.atMs - 4,
          gameCase.atMs,
        ],
      );
      const reference = at60[0] ?? Buffer.alloc(0);
      const [early = 0, ...near] = await Promise.all(
        atOther.map((shot) => clearlyDifferent(shot, reference)),
      );
      expect(Math.min(...near)).toBeLessThan(400);
      // The same count sees a win that is 40 ms off.
      expect(early).toBeGreaterThan(800);
    });
  }
}

test("F3: sharpness step-down re-renders immediately matching pre-step pixels without blanking", async ({
  browser,
}) => {
  const folder = await copyGame(temp);
  await server.start({ rounds: "largest-win" });
  const { dev, url } = await startClient(folder);
  const ctx = await browser.newContext({
    viewport: { width: 240, height: 420 },
    deviceScaleFactor: 2.5,
    hasTouch: true,
    isMobile: true,
  });
  const page = await ctx.newPage();
  try {
    await page.clock.install();
    // Drive at 40 Hz (25 ms/frame < 54 fps) so sharpness steps down after warmup + 1 s,
    // and audit that WebGL actually draws synchronously after `canvas.width` shrinks
    // (before any subsequent animation frame runs).
    await page.addInitScript(() => {
      const audit = {
        drawCalls: 0,
        shrunk: false,
        drawsInSameCallback: 0,
      };
      (
        window as Window & {
          __resizeAudit?: typeof audit;
        }
      ).__resizeAudit = audit;

      const wrapGl = (proto: {
        drawElements?: (...args: never[]) => void;
        drawArrays?: (...args: never[]) => void;
      }) => {
        if (proto.drawElements) {
          const orig = proto.drawElements;
          proto.drawElements = function (...args: never[]) {
            audit.drawCalls++;
            orig.apply(this, args);
          };
        }
        if (proto.drawArrays) {
          const orig = proto.drawArrays;
          proto.drawArrays = function (...args: never[]) {
            audit.drawCalls++;
            orig.apply(this, args);
          };
        }
      };
      if (typeof WebGL2RenderingContext !== "undefined") {
        wrapGl(WebGL2RenderingContext.prototype);
      }
      if (typeof WebGLRenderingContext !== "undefined") {
        wrapGl(WebGLRenderingContext.prototype);
      }

      window.requestAnimationFrame = (cb) =>
        window.setTimeout(() => {
          const canvas = document.querySelector("canvas");
          const wBefore = canvas?.width ?? 0;
          const drawsBefore = audit.drawCalls;
          cb(performance.now());
          const wAfter = canvas?.width ?? 0;
          if (wBefore > 0 && wAfter > 0 && wAfter < wBefore && !audit.shrunk) {
            audit.shrunk = true;
            audit.drawsInSameCallback = audit.drawCalls - drawsBefore;
          }
        }, 25);
      window.cancelAnimationFrame = (id) => window.clearTimeout(id);
    });
    await page.goto(`${url}?speed-probe`);
    await waitForProbe(page);
    const startWidth = await page.evaluate(
      () => window.__mechanariaSpeedProbe!.canvasInfo().width,
    );
    await holdTime(page);
    await startRound(page);

    // Advance through the warmup + first slow second without taking 50 redundant screenshots.
    await page.clock.runFor(1350);
    let prevShot = await page.locator("canvas").screenshot();
    let stepped = false;
    for (let i = 0; i < 30; i++) {
      await page.clock.runFor(25);
      const widthNow = await page.evaluate(
        () => window.__mechanariaSpeedProbe!.canvasInfo().width,
      );
      if (widthNow < startWidth) {
        stepped = true;
        const audit = await page.evaluate(
          () =>
            (
              window as Window & {
                __resizeAudit?: {
                  readonly shrunk: boolean;
                  readonly drawsInSameCallback: number;
                };
              }
            ).__resizeAudit,
        );
        expect(audit?.shrunk).toBe(true);
        expect(
          audit?.drawsInSameCallback ?? 0,
          "must re-render immediately in the same callback after sharpness resize",
        ).toBeGreaterThan(0);
        const shot = await page.locator("canvas").screenshot();
        // Compare actual pixels immediately after step-down against the frame right before it.
        const cmp = await comparePngPixels(page, prevShot, shot);
        expect(cmp.nonBlackRatioB).toBeGreaterThan(0.5);
        expect(cmp.meanAbsDiff).toBeLessThan(25);
        break;
      }
      prevShot = await page.locator("canvas").screenshot();
    }
    expect(stepped).toBe(true);
  } finally {
    await ctx.close();
    await dev.close();
  }
});
