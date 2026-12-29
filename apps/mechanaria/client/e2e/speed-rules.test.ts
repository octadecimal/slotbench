import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { createServer as vite } from "vite";
import { copyGame } from "./game-folder.ts";
import { createServer, freePort } from "./server.ts";
import { drawLess, holdTime, startRound } from "./time.ts";
import type {} from "../src/speed-probe.ts";

const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);
const repoRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const ansiPattern = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

let temp: string;
let serverPort: string;
let server: ReturnType<typeof createServer>;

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
      cacheDir: join(temp, "vite"),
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

test("?check refuses to place bets against a server without --check", async ({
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
    await page.goto(`${url}?check`);
    const result = page.locator("#mechanaria-check-result");
    await expect(result).toBeVisible();
    await expect(result).toContainText("Check refused");
    await expect(result).toContainText("No bets were placed");
    expect(spinRequests).toBe(0);
  } finally {
    await dev.close();
  }
});

test("?check runs twice on a --check preview (portrait and landscape) with the same rounds", async ({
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
      { label: "portrait", width: 225, height: 400 },
      { label: "landscape", width: 400, height: 225 },
    ]) {
      const ctx = await browser.newContext({
        viewport: { width: view.width, height: view.height },
      });
      const page = await ctx.newPage();
      const spinTotals: string[] = [];
      let normalSpinCalls = 0;
      page.on("request", (req) => {
        if (new URL(req.url()).pathname === "/api/spin") normalSpinCalls++;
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
      await drawLess(page);
      await page.goto(`${url}?check`);
      const result = page.locator("#mechanaria-check-result");
      // Wait for /api/check/plan and /api/check/session to settle before stepping held time.
      await expect(result).toContainText(/Measuring screen rate|Running check/);
      for (let i = 0; i < 120; i++) {
        const text = (await result.textContent()) ?? "";
        if (text.includes("Check passed") || text.includes("Check too slow")) {
          break;
        }
        await page.clock.runFor(500);
      }
      await expect(result).toContainText(view.label);
      await expect(result).toContainText("largest-win:");
      await expect(result).toContainText("big-win: left out");
      expect(normalSpinCalls).toBe(0);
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
    await page.goto(`${url}?check`);
    const result = page.locator("#mechanaria-check-result");
    // Wait until ?check has already passed its initial server check and started the rest wait.
    await expect(result).toContainText(/Running check: rest/);

    // Swap the --check server for a normal server on the same port while ?check waits!
    await checkSrv.stop();
    await normalSrv.start({ rounds: "loss" });

    // When ?check attempts its first spin, /api/check/spin 404s and ?check refuses with zero normal spins.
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

test("hidden page draws nothing for 5 s even when a timer fires and returns without jumping", async ({
  page,
}) => {
  const folder = await copyGame(temp);
  await server.start({ rounds: "loss" });
  const { dev, url } = await startClient(folder);
  try {
    await page.clock.install();
    await page.goto(`${url}?speed-probe`);
    await waitForProbe(page);
    await holdTime(page);

    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });

    // Trigger a spin/timer and advance 5 s while hidden; nothing may be drawn.
    await page.evaluate(() => window.__mechanariaSpeedProbe!.resetMeter());
    await page.keyboard.press("Space");
    await page.clock.runFor(5000);
    const snap = await page.evaluate(() =>
      window.__mechanariaSpeedProbe!.snapshotMeter(),
    );
    expect(snap.totalDraws).toBe(0);

    // Coming back from hidden draws once and leaves a visible canvas.
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => false,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.clock.runFor(50);
    const hasPixels = await page.evaluate(() => {
      const c = document.querySelector("canvas");
      return Boolean(c && c.width > 0 && c.height > 0);
    });
    expect(hasPixels).toBe(true);
  } finally {
    await dev.close();
  }
});

test("same picture at 60, 120, and 144 Hz steps with held clock during spin and win", async ({
  browser,
}) => {
  const folder = await copyGame(temp);
  await server.start({ rounds: "largest-win,largest-win,largest-win" });
  const { dev, url } = await startClient(folder);
  const spinCaptures: Buffer[] = [];
  const winCaptures: Buffer[] = [];
  try {
    // 250 ms and 1500 ms are exact multiples of 1/60 s, 1/120 s, and 1/144 s.
    for (const hz of [60, 120, 144]) {
      const ctx = await browser.newContext({
        viewport: { width: 320, height: 180 },
      });
      const page = await ctx.newPage();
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
      }, hz);
      await page.goto(url);
      await expect(
        page.getByRole("button", { name: "Spin", exact: true }),
      ).toBeEnabled();
      await page.clock.pauseAt(1_700_000_060_000);
      await startRound(page);

      // Step cleanly to t = 250 ms (mid-spin)
      await page.clock.runFor(250);
      spinCaptures.push(await page.locator("canvas").screenshot());

      // Step cleanly to t = 1500 ms (mid-win)
      await page.clock.runFor(1250);
      winCaptures.push(await page.locator("canvas").screenshot());
      await ctx.close();
    }
    expect(spinCaptures[1]?.equals(spinCaptures[0]!)).toBe(true);
    expect(spinCaptures[2]?.equals(spinCaptures[0]!)).toBe(true);
    expect(winCaptures[1]?.equals(winCaptures[0]!)).toBe(true);
    expect(winCaptures[2]?.equals(winCaptures[0]!)).toBe(true);
  } finally {
    await dev.close();
  }
});

test("sharpness step-down re-renders immediately without blanking the canvas", async ({
  browser,
}) => {
  const folder = await copyGame(temp);
  await server.start({ rounds: "largest-win" });
  const { dev, url } = await startClient(folder);
  const ctx = await browser.newContext({
    viewport: { width: 412, height: 892 },
    deviceScaleFactor: 3.5,
    hasTouch: true,
    isMobile: true,
  });
  const page = await ctx.newPage();
  try {
    await page.clock.install();
    // Drive at 40 Hz (25 ms/frame < 54 fps) so sharpness steps down after warmup + 1 s.
    await page.addInitScript(() => {
      window.requestAnimationFrame = (cb) =>
        window.setTimeout(() => cb(performance.now()), 25);
      window.cancelAnimationFrame = (id) => window.clearTimeout(id);
    });
    await page.goto(`${url}?speed-probe`);
    await waitForProbe(page);
    const startWidth = await page.evaluate(
      () => window.__mechanariaSpeedProbe!.canvasInfo().width,
    );
    await holdTime(page);
    await startRound(page);

    // Step frame by frame until the canvas shrinks (sharpness step-down occurred).
    let stepped = false;
    for (let i = 0; i < 120; i++) {
      await page.clock.runFor(25);
      const widthNow = await page.evaluate(
        () => window.__mechanariaSpeedProbe!.canvasInfo().width,
      );
      if (widthNow < startWidth) {
        stepped = true;
        // Immediately after the step (before any subsequent frame), the canvas must not be blank.
        const shot = await page.locator("canvas").screenshot();
        expect(shot.byteLength).toBeGreaterThan(5000);
        break;
      }
    }
    expect(stepped).toBe(true);
  } finally {
    await ctx.close();
    await dev.close();
  }
});
