import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type BrowserContext } from "@playwright/test";
import {
  measureMovement,
  slidingMinInWindow,
  type MeterSnapshot,
  type YardstickResult,
} from "mechanaria-engine-core/systems/clock";
import {
  checkGameFingerprint,
  type CheckPlan,
} from "mechanaria-engine-core/wire";
import {
  analyzePart1,
  analyzePart2Rounds,
  isRoundWithinDrift,
  verifyBrowserEnvironment,
  type CheckStatus,
  type MomentStretches,
  type Part2RoundSample,
} from "./speed-metrics.ts";

const repoRoot = resolve(import.meta.dirname, "../../../..");
const clientPort = 5652;
const serverPort = 5653;
const ansiPattern = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

function waitForOutput(
  proc: ReturnType<typeof spawn>,
  pattern: RegExp,
  timeoutMs = 20_000,
) {
  return new Promise<string>((res, rej) => {
    let out = "";
    const cleanup = () => {
      clearTimeout(timer);
      proc.stdout?.off("data", onData);
      proc.stderr?.off("data", onData);
      proc.off("exit", onExit);
      proc.off("error", onError);
    };
    const timer = setTimeout(() => {
      cleanup();
      rej(new Error(`Timeout waiting for ${pattern}\n${out}`));
    }, timeoutMs);
    const onData = (chunk: Buffer) => {
      out += chunk.toString();
      const clean = out.replace(ansiPattern, "");
      if (pattern.test(clean)) {
        cleanup();
        res(clean);
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      rej(
        new Error(
          `Process exited (${String(code ?? signal)}) before ${pattern}\n${out}`,
        ),
      );
    };
    const onError = (error: Error) => {
      cleanup();
      rej(new Error(`Process failed to start: ${error.message}\n${out}`));
    };
    proc.stdout?.on("data", onData);
    proc.stderr?.on("data", onData);
    proc.once("exit", onExit);
    proc.once("error", onError);
  });
}

async function startStack(gameFolder: string, dataDir: string) {
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  delete childEnv["NODE_ENV"];

  const serverProc = spawn(
    process.execPath,
    [
      "apps/mechanaria/server/src/main.ts",
      "--game",
      gameFolder,
      "--data",
      dataDir,
      "--port",
      String(serverPort),
      "--check",
    ],
    { cwd: repoRoot, env: childEnv, stdio: ["ignore", "pipe", "pipe"] },
  );
  await waitForOutput(serverProc, /http:\/\/127\.0\.0\.1:/);

  const viteProc = spawn(
    process.execPath,
    ["node_modules/vite/bin/vite.js", "--port", String(clientPort)],
    {
      cwd: resolve(repoRoot, "apps/mechanaria/client"),
      env: {
        ...childEnv,
        MECHANARIA_GAME: gameFolder,
        MECHANARIA_SERVER_PORT: String(serverPort),
        MECHANARIA_CLIENT_PORT: String(clientPort),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  try {
    await waitForOutput(viteProc, new RegExp(`127\\.0\\.0\\.1:${clientPort}`));
  } catch (error) {
    viteProc.kill();
    serverProc.kill();
    throw error;
  }

  return {
    url: `http://127.0.0.1:${clientPort}/`,
    async stop() {
      viteProc.kill();
      serverProc.kill();
      await new Promise((r) => setTimeout(r, 300));
    },
  };
}

async function fetchCheckPlan(baseUrl: string): Promise<CheckPlan> {
  const res = await fetch(new URL("./api/check/plan", baseUrl));
  if (!res.ok) {
    throw new Error(
      `GET /api/check/plan returned HTTP ${res.status} (start server with --check).`,
    );
  }
  const checked = checkGameFingerprint(await res.json());
  if (!checked.ok || !checked.value.check) {
    throw new Error(
      "The answering server did not advertise recorded check rounds on GET /api/check/plan (start server with --check).",
    );
  }
  return checked.value.check;
}

function withParam(url: string, param: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}${param}`;
}

function combineStatus(a: CheckStatus, b: CheckStatus): CheckStatus {
  if (a === "invalid" || b === "invalid") return "invalid";
  if (a === "fail" || b === "fail") return "fail";
  if (a === "no-judgement" || b === "no-judgement") return "no-judgement";
  return "pass";
}

async function runPart1(url: string, plan: CheckPlan): Promise<CheckStatus> {
  console.log("\n--- Part 1: the work (GPU + 4x CPU throttle) ---");
  for (const { name, reason } of plan.omitted) {
    console.log(`  omitted: ${name} (${reason})`);
  }
  const browser = await chromium.launch({
    headless: true,
    args: ["--use-gl=angle", "--use-angle=d3d11"],
  });
  let overall: CheckStatus = "pass";
  const screens = [
    {
      label: "892x412@3.5 (phone)",
      width: 892,
      height: 412,
      dpr: 3.5,
      hasTouch: true,
    },
    {
      label: "412x892@3.5 (phone)",
      width: 412,
      height: 892,
      dpr: 3.5,
      hasTouch: true,
    },
    {
      label: "1920x1080@1 (desktop)",
      width: 1920,
      height: 1080,
      dpr: 1,
      hasTouch: false,
    },
  ];

  const probeUrl = withParam(url, "speed-probe=check");

  try {
    for (const scr of screens) {
      const ctx = await browser.newContext({
        viewport: { width: scr.width, height: scr.height },
        deviceScaleFactor: scr.dpr,
        hasTouch: scr.hasTouch,
        isMobile: scr.hasTouch,
      });
      const page = await ctx.newPage();
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
      await page.goto(probeUrl);
      await page.waitForFunction(
        `Boolean(window.__mechanariaSpeedProbe)`,
        undefined,
        { timeout: 15_000 },
      );
      await page.evaluate(`window.__mechanariaSpeedProbe.waitForIdle(15000)`);

      const rafFps = await page.evaluate<number>(
        `window.__mechanariaSpeedProbe.measureRaf(1000)`,
      );
      const startCanvas = await page.evaluate<{
        readonly width: number;
        readonly height: number;
        readonly cssWidth: number;
        readonly cssHeight: number;
        readonly renderer: string;
      }>(`window.__mechanariaSpeedProbe.canvasInfo()`);

      const verified = verifyBrowserEnvironment({
        rafFps,
        renderer: startCanvas.renderer,
        requireGpu: true,
      });
      if (!verified.ok) {
        throw new Error(`Part 1 refused [${scr.label}]: ${verified.reason}`);
      }

      const maxFrameRate = await page.evaluate<number | undefined>(
        `window.__mechanariaSpeedProbe.maxFrameRate()`,
      );
      const targetFps =
        maxFrameRate !== undefined ? Math.min(60, maxFrameRate) : 60;

      const startSharpness = await page.evaluate<number>(
        `window.__mechanariaSpeedProbe.sharpness()`,
      );

      // 5s at rest (movement comes from the meter).
      const restSnap = await page.evaluate<MeterSnapshot>(
        `window.__mechanariaSpeedProbe.measureRest(5000)`,
      );
      const movingAtRest = restSnap.stretches.length > 0;

      // Play every moment in the server's check plan. Retry disturbed/hidden moments up to twice.
      const moments: MomentStretches[] = [];
      for (let i = 0; i < plan.moments.length; i++) {
        const { name } = plan.moments[i]!;
        const waitForStillAfter = plan.moments[i + 1]?.name !== "next-spin";
        let snap: MeterSnapshot = {
          stretches: [],
          restDraws: 0,
          totalDraws: 0,
          hiddenDuring: false,
        };
        let attempts = 0;
        for (let attempt = 1; attempt <= 3; attempt++) {
          attempts = attempt;
          if (attempt > 1) {
            await page.evaluate(
              `window.__mechanariaSpeedProbe.setCheckMomentRetry(${i})`,
            );
            await page.evaluate(`window.__mechanariaSpeedProbe.resetMeter()`);
          }
          snap = await page.evaluate<MeterSnapshot>(
            `window.__mechanariaSpeedProbe.playRound(20000, ${JSON.stringify({
              waitForStillAfter,
              resetBefore: i === 0 && attempt === 1,
              movingAtRest,
            })})`,
          );
          if (attempt > 1) {
            await page.evaluate(
              `window.__mechanariaSpeedProbe.setCheckMomentRetry(undefined)`,
            );
          }
          const probeSummary = measureMovement(snap.stretches, {
            windowMs: 1000,
            targetFps,
            dueFps: targetFps,
            browserFps: rafFps,
            allowedMissed: 1,
          });
          if (!probeSummary.disturbed && !snap.hiddenDuring) break;
        }
        moments.push({ moment: name, stretches: snap.stretches, attempts });
      }

      const endSharpness = await page.evaluate<number>(
        `window.__mechanariaSpeedProbe.sharpness()`,
      );

      const report = analyzePart1({
        browserFps: rafFps,
        targetFps,
        rest: restSnap,
        startSharpness,
        endSharpness,
        moments,
      });
      overall = combineStatus(overall, report.status);

      const badge = report.status.toUpperCase();
      console.log(
        `[${scr.label}] ${badge} | GPU: ${startCanvas.renderer} | rAF: ${rafFps.toFixed(1)} Hz (target ${targetFps} fps) | canvas: ${startCanvas.width}x${startCanvas.height} | sharpness: ${startSharpness.toFixed(2)} -> ${endSharpness.toFixed(2)} | p99 work: ${report.p99WorkMs.toFixed(2)} ms (max ${report.maxWorkMs.toFixed(2)} ms, n=${report.totalSamples}) | rest: ${restSnap.restDraws} draws, ${restSnap.stretches.length} stretches`,
      );
      for (const m of report.momentReports) {
        console.log(
          `    ${m.moment}: ${Math.round(m.durationMs)} ms, drawn ${m.drawnCount}/${m.expectedCount}, missed ${m.missedCount}, slowest 1s: ${Math.round(m.worstWindowFps)} fps${m.attempts > 1 ? ` (attempt ${m.attempts}/3)` : ""}${m.disturbed ? " [DISTURBED]" : ""}`,
        );
      }
      for (const r of report.reasons) console.log(`  reason: ${r}`);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  return overall;
}

async function measureEngineYardstick(
  ctx: BrowserContext,
  url: string,
  layers: number,
  durationMs = 2000,
): Promise<YardstickResult> {
  const page = await ctx.newPage();
  try {
    await page.goto(withParam(url, `yardstick=${layers}`));
    await page.waitForFunction(
      `Boolean(window.__mechanariaYardstick)`,
      undefined,
      { timeout: 15_000 },
    );
    return await page.evaluate<YardstickResult>(
      `window.__mechanariaYardstick.measure(${durationMs})`,
    );
  } finally {
    await page.close();
  }
}

async function runPart2(url: string, plan: CheckPlan): Promise<CheckStatus> {
  console.log(
    "\n--- Part 2: the pixels (SwiftShader uncapped + 1.75M-point phone yardstick; up to 8 rounds for 3 clean) ---",
  );
  console.log(
    "  Yardstick uses the phone 1.75M-point ceiling (or full density if less), independent of the game's maxSharpness; a game capped lower intentionally gains from drawing fewer points.",
  );
  const browser = await chromium.launch({
    headless: true,
    args: ["--disable-frame-rate-limit", "--disable-gpu-vsync"],
  });
  let overall: CheckStatus = "pass";
  const screens = [
    { label: "412x892@3.5 (phone)", width: 412, height: 892, dpr: 3.5 },
    { label: "892x412@3.5 (phone)", width: 892, height: 412, dpr: 3.5 },
  ];
  const probeUrl = withParam(url, "speed-probe=check");
  const expensiveMoments = new Set(["big-win", "largest-win", "special-win"]);

  try {
    for (const scr of screens) {
      const ctx = await browser.newContext({
        viewport: { width: scr.width, height: scr.height },
        deviceScaleFactor: scr.dpr,
        hasTouch: true,
        isMobile: true,
      });

      const allSamples: Part2RoundSample[] = [];
      let goodCount = 0;
      let restCanvasLabel = "";
      let peakCanvasLabel = "";
      let swRenderer = "";
      let yardstickCanvasLabel = "";

      for (let roundIdx = 0; roundIdx < 8 && goodCount < 3; roundIdx++) {
        const before4 = await measureEngineYardstick(ctx, url, 4, 2500);
        if (!/swiftshader|llvmpipe|software/i.test(before4.renderer)) {
          throw new Error(
            `Part 2 requires software rendering (SwiftShader), got "${before4.renderer || "unknown"}".`,
          );
        }
        const before6 = await measureEngineYardstick(ctx, url, 6, 2500);
        yardstickCanvasLabel = `${before4.width}x${before4.height}`;

        const page = await ctx.newPage();
        let restFps = 0;
        let peakFps = Number.POSITIVE_INFINITY;
        try {
          await page.goto(probeUrl);
          await page.waitForFunction(
            `Boolean(window.__mechanariaSpeedProbe)`,
            undefined,
            { timeout: 20_000 },
          );
          await page.evaluate(
            `window.__mechanariaSpeedProbe.waitForIdle(20000)`,
          );
          // Keep sharpness fixed at its starting value throughout Part 2.
          await page.evaluate(
            `window.__mechanariaSpeedProbe.setSharpnessLocked(true)`,
          );

          const info = await page.evaluate<{
            readonly renderer: string;
          }>(`window.__mechanariaSpeedProbe.canvasInfo()`);
          swRenderer = info.renderer;

          const rest = await page.evaluate<{
            readonly frames: number;
            readonly elapsedMs: number;
            readonly fps: number;
            readonly width: number;
            readonly height: number;
          }>(`window.__mechanariaSpeedProbe.measureContinuousRest(2000)`);
          restFps = rest.fps;
          restCanvasLabel = `${rest.width}x${rest.height}`;

          for (const { name } of plan.moments) {
            if (expensiveMoments.has(name)) {
              const continuous = await page.evaluate<{
                readonly drawTimes: readonly number[];
                readonly startMs: number;
                readonly endMs: number;
                readonly width: number;
                readonly height: number;
              }>(`window.__mechanariaSpeedProbe.playContinuousRound(45000)`);
              peakCanvasLabel = `${continuous.width}x${continuous.height}`;
              const worst = slidingMinInWindow(
                continuous.drawTimes,
                continuous.startMs,
                continuous.endMs,
                1000,
              );
              const fps =
                worst !== undefined
                  ? worst
                  : (continuous.drawTimes.length * 1000) /
                    Math.max(1, continuous.endMs - continuous.startMs);
              if (fps < peakFps) peakFps = fps;
            } else {
              await page.evaluate(
                `window.__mechanariaSpeedProbe.playRound(30000)`,
              );
            }
          }
        } finally {
          await page.close();
        }
        if (peakFps === Number.POSITIVE_INFINITY) {
          peakFps = restFps;
          peakCanvasLabel = restCanvasLabel;
        }

        const after4 = await measureEngineYardstick(ctx, url, 4, 2500);
        const after6 = await measureEngineYardstick(ctx, url, 6, 2500);

        const sample: Part2RoundSample = {
          before4Fps: before4.fps,
          after4Fps: after4.fps,
          restFps,
          before6Fps: before6.fps,
          after6Fps: after6.fps,
          peakFps,
        };
        allSamples.push(sample);
        if (isRoundWithinDrift(sample)) {
          goodCount++;
        } else {
          console.log(
            `  [${scr.label}] round ${roundIdx + 1} drifted > 5% (4-layer ${before4.fps.toFixed(1)}->${after4.fps.toFixed(1)}, 6-layer ${before6.fps.toFixed(1)}->${after6.fps.toFixed(1)}); discarded`,
          );
        }
      }

      const report = analyzePart2Rounds(allSamples);
      overall = combineStatus(overall, report.status);

      console.log(
        `[${scr.label}] ${report.status.toUpperCase()} (${report.goodRounds} clean / ${allSamples.length} rounds) | SW: ${swRenderer} | game canvas: rest ${restCanvasLabel}, peak ${peakCanvasLabel} vs yardstick: ${yardstickCanvasLabel}`,
      );
      console.log(
        `    rest: ${report.restGame.median.toFixed(1)} fps [${report.restGame.min.toFixed(1)}..${report.restGame.max.toFixed(1)}] vs 4-layer ${report.restYardstick.median.toFixed(1)} fps [${report.restYardstick.min.toFixed(1)}..${report.restYardstick.max.toFixed(1)}] (${(report.restRatio * 100).toFixed(1)}%)`,
      );
      console.log(
        `    peak: ${report.peakGame.median.toFixed(1)} fps [${report.peakGame.min.toFixed(1)}..${report.peakGame.max.toFixed(1)}] vs 6-layer ${report.peakYardstick.median.toFixed(1)} fps [${report.peakYardstick.min.toFixed(1)}..${report.peakYardstick.max.toFixed(1)}] (${(report.peakRatio * 100).toFixed(1)}%)`,
      );
      for (const r of report.reasons) console.log(`  reason: ${r}`);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  return overall;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    part: { type: "string" },
  },
});

const target =
  positionals[0] ?? resolve(repoRoot, "libs/mechanaria/games/pocket-lines");
const isUrl = /^https?:\/\//.test(target);
const tempDir = isUrl
  ? undefined
  : await mkdtemp(join(tmpdir(), "mech-speed-"));
const stack = isUrl
  ? undefined
  : await startStack(
      existsSync(target) ? resolve(target) : resolve(repoRoot, target),
      tempDir!,
    );

try {
  const url = stack ? stack.url : target;
  const plan = await fetchCheckPlan(url);
  let status: CheckStatus = "pass";
  if (!values.part || values.part === "1") {
    status = combineStatus(status, await runPart1(url, plan));
  }
  if (!values.part || values.part === "2") {
    status = combineStatus(status, await runPart2(url, plan));
  }
  if (status === "no-judgement") process.exitCode = 2;
  else if (status !== "pass") process.exitCode = 1;
} finally {
  await stack?.stop();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
}
