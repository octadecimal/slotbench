import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";
import {
  analyzePart1,
  analyzePart2,
  verifyBrowserEnvironment,
  type MomentSamples,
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
    const timer = setTimeout(
      () => rej(new Error(`Timeout waiting for ${pattern}\n${out}`)),
      timeoutMs,
    );
    const onData = (chunk: Buffer) => {
      out += chunk.toString();
      const clean = out.replace(ansiPattern, "");
      if (pattern.test(clean)) {
        clearTimeout(timer);
        proc.stdout?.off("data", onData);
        proc.stderr?.off("data", onData);
        res(clean);
      }
    };
    proc.stdout?.on("data", onData);
    proc.stderr?.on("data", onData);
    proc.once("exit", (code) => {
      clearTimeout(timer);
      rej(new Error(`Process exited ${code} before ${pattern}\n${out}`));
    });
  });
}

async function startStack(gameFolder: string, dataDir: string) {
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
    { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] },
  );
  await waitForOutput(serverProc, /http:\/\/127\.0\.0\.1:/);

  const viteProc = spawn(
    process.execPath,
    ["node_modules/vite/bin/vite.js", "--port", String(clientPort)],
    {
      cwd: resolve(repoRoot, "apps/mechanaria/client"),
      env: {
        ...process.env,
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

const initStageProbeScript = `(() => {
  const w = window;
  w.__speedProbe = { draws: [], workMs: [], renderer: "" };
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    const ctx = origGetContext.call(this, type, attrs);
    if (ctx && (type === "webgl2" || type === "webgl") && !ctx.__probed) {
      ctx.__probed = true;
      try {
        const ext = ctx.getExtension("WEBGL_debug_renderer_info");
        w.__speedProbe.renderer = ext
          ? String(ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL))
          : String(ctx.getParameter(ctx.RENDERER));
      } catch {}
      let frameStart = -1;
      const markStart = () => {
        if (frameStart < 0) {
          frameStart = performance.now();
          w.__speedProbe.draws.push(frameStart);
          queueMicrotask(() => {
            w.__speedProbe.workMs.push(performance.now() - frameStart);
            frameStart = -1;
          });
        }
      };
      const origClear = ctx.clear.bind(ctx);
      ctx.clear = function (...args) {
        markStart();
        return origClear(...args);
      };
      const origDrawElements = ctx.drawElements.bind(ctx);
      ctx.drawElements = function (...args) {
        markStart();
        return origDrawElements(...args);
      };
    }
    return ctx;
  };
})();`;

function yardstickHtml(
  width: number,
  height: number,
  dpr: number,
  layers: number,
) {
  const maxPoints = 1_750_000;
  const resolution = Math.min(dpr, Math.sqrt(maxPoints / (width * height)));
  const pw = Math.max(1, Math.round(width * resolution));
  const ph = Math.max(1, Math.round(height * resolution));
  return `<!doctype html><html><body style="margin:0;background:#000"><canvas id="c" width="${pw}" height="${ph}" style="width:${width}px;height:${height}px;display:block"></canvas><script>
const c = document.getElementById('c');
const gl = c.getContext('webgl2', { alpha: true });
const vs = gl.createShader(gl.VERTEX_SHADER);
gl.shaderSource(vs, '#version 300 es\\nin vec2 p;out vec2 uv;void main(){uv=p*0.5+0.5;gl_Position=vec4(p,0,1);}');
gl.compileShader(vs);
const fs = gl.createShader(gl.FRAGMENT_SHADER);
gl.shaderSource(fs, '#version 300 es\\nprecision mediump float;in vec2 uv;uniform sampler2D t;out vec4 o;void main(){o=texture(t,uv);}');
gl.compileShader(fs);
const prog = gl.createProgram();
gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog); gl.useProgram(prog);
const buf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, buf);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,1,-1,-1,1,1,1]), gl.STATIC_DRAW);
gl.enableVertexAttribArray(0);
gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
const tex = gl.createTexture();
gl.bindTexture(gl.TEXTURE_2D, tex);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 64, 64, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(64*64*4).fill(180));
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
gl.enable(gl.BLEND);
gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
window.__yardstickFps = async (ms) => {
  let frames = 0;
  const start = performance.now();
  return await new Promise((resolve) => {
    function step(now) {
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      for (let i = 0; i < ${layers}; i++) gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      frames++;
      if (now - start >= ms) resolve(frames * 1000 / (now - start));
      else requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  });
};
</script></body></html>`;
}

async function runPart1(url: string) {
  console.log("\n--- Part 1: the work (GPU + 4x CPU throttle) ---");
  const browser = await chromium.launch({
    headless: true,
    args: ["--use-gl=angle", "--use-angle=d3d11"],
  });
  let allPass = true;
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
  try {
    for (const scr of screens) {
      const ctx = await browser.newContext({
        viewport: { width: scr.width, height: scr.height },
        deviceScaleFactor: scr.dpr,
        hasTouch: scr.hasTouch,
        isMobile: scr.hasTouch,
      });
      const page = await ctx.newPage();
      await page.addInitScript(initStageProbeScript);
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
      await page.goto(url);
      await page.locator("canvas").waitFor({ state: "visible" });
      await page.waitForTimeout(1200);

      const envCheck = await page.evaluate<{
        readonly rafFps: number;
        readonly renderer: string;
      }>(`(async () => {
        const rafFps = await new Promise((res) => {
          let n = 0;
          const start = performance.now();
          function tick(t) {
            n++;
            if (t - start >= 1000) res((n * 1000) / (t - start));
            else requestAnimationFrame(tick);
          }
          requestAnimationFrame(tick);
        });
        return { rafFps, renderer: window.__speedProbe.renderer };
      })()`);
      const verified = verifyBrowserEnvironment({
        ...envCheck,
        requireGpu: true,
      });
      if (!verified.ok) {
        throw new Error(`Part 1 refused [${scr.label}]: ${verified.reason}`);
      }

      const startCanvas = await page.evaluate<{
        readonly w: number;
        readonly h: number;
      }>(`(() => {
        const c = document.querySelector("canvas");
        return { w: c ? c.width : 0, h: c ? c.height : 0 };
      })()`);
      const startSharpness = startCanvas.w / scr.width;

      // Rest 5s
      await page.evaluate(`(() => {
        window.__speedProbe.draws.length = 0;
        window.__speedProbe.workMs.length = 0;
      })()`);
      await page.waitForTimeout(5000);
      const restDraws = await page.evaluate<number>(
        `window.__speedProbe.draws.length`,
      );

      const moments: MomentSamples[] = [];
      for (const moment of ["spin", "big-win", "next-spin"]) {
        const startMs = await page.evaluate<number>(`(() => {
          window.__speedProbe.draws.length = 0;
          window.__speedProbe.workMs.length = 0;
          return performance.now();
        })()`);
        await page.keyboard.press("Space");
        // Wait for the round to start (Raise the bet disables) and finish (re-enables).
        const raiseBet = page.getByRole("button", {
          name: "Raise the bet",
          exact: true,
        });
        await raiseBet.waitFor({ state: "visible" });
        const btnHandle = await raiseBet.elementHandle();
        try {
          await page.waitForFunction(`btn => btn.disabled`, btnHandle, {
            timeout: 2000,
          });
          await page.waitForFunction(`btn => !btn.disabled`, btnHandle, {
            timeout: 10000,
          });
        } catch {
          await page.waitForTimeout(3000);
        }
        const { draws, workMs } = await page.evaluate<{
          readonly draws: number[];
          readonly workMs: number[];
        }>(`({
          draws: window.__speedProbe.draws.slice(),
          workMs: window.__speedProbe.workMs.slice(),
        })`);
        const activeStart =
          draws.find(
            (t, idx) => idx + 1 < draws.length && draws[idx + 1]! - t < 40,
          ) ??
          draws[0] ??
          startMs;
        const activeEnd = draws.at(-1) ?? activeStart;
        moments.push({
          moment,
          draws,
          workMs,
          startMs: activeStart,
          endMs: activeEnd,
        });
      }

      const endCanvas = await page.evaluate<{
        readonly w: number;
        readonly h: number;
      }>(`(() => {
        const c = document.querySelector("canvas");
        return { w: c ? c.width : 0, h: c ? c.height : 0 };
      })()`);
      const endSharpness = endCanvas.w / scr.width;

      const report = analyzePart1({
        targetFps: 60,
        restDraws,
        hasIdleClip: false,
        startSharpness,
        endSharpness,
        moments,
      });
      if (!report.pass) allPass = false;
      console.log(
        `[${scr.label}] ${report.pass ? "PASS" : "FAIL"} | GPU: ${envCheck.renderer} | rAF: ${envCheck.rafFps.toFixed(1)} Hz | canvas: ${startCanvas.w}x${startCanvas.h} | slowest: ${report.slowestFps} fps in ${report.slowestMoment} | p99 work: ${report.p99WorkMs.toFixed(2)} ms (max ${report.maxWorkMs.toFixed(2)} ms) | rest: ${restDraws}${report.disturbed ? " | DISTURBED" : ""}`,
      );
      if (!report.pass) {
        for (const r of report.reasons) console.log(`  reason: ${r}`);
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  return allPass;
}

async function runPart2(url: string) {
  console.log("\n--- Part 2: the pixels (SwiftShader + yardstick) ---");
  const browser = await chromium.launch({
    headless: true,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  let allPass = true;
  const screens = [
    { label: "412x892@3.5 (phone)", width: 412, height: 892, dpr: 3.5 },
    { label: "892x412@3.5 (phone)", width: 892, height: 412, dpr: 3.5 },
  ];
  const part2Url = `${url}${url.includes("?") ? "&" : "?"}measure=part2`;

  const measureYardstick = async (
    ctx: Awaited<ReturnType<typeof browser.newContext>>,
    width: number,
    height: number,
    dpr: number,
    layers: number,
  ) => {
    const p = await ctx.newPage();
    await p.setContent(yardstickHtml(width, height, dpr, layers));
    const fps = await p.evaluate<number>(`window.__yardstickFps(2000)`);
    await p.close();
    return fps;
  };

  try {
    for (const scr of screens) {
      const ctx = await browser.newContext({
        viewport: { width: scr.width, height: scr.height },
        deviceScaleFactor: scr.dpr,
        hasTouch: true,
        isMobile: true,
      });

      const before4 = await measureYardstick(
        ctx,
        scr.width,
        scr.height,
        scr.dpr,
        4,
      );
      const before6 = await measureYardstick(
        ctx,
        scr.width,
        scr.height,
        scr.dpr,
        6,
      );

      const page = await ctx.newPage();
      await page.addInitScript(initStageProbeScript);
      await page.goto(part2Url);
      await page.locator("canvas").waitFor({ state: "visible" });
      await page.waitForTimeout(1200);

      const canvasInfo = await page.evaluate<{
        readonly cw: number;
        readonly ch: number;
        readonly renderer: string;
      }>(`(() => {
        const c = document.querySelector("canvas");
        return { cw: c ? c.width : 0, ch: c ? c.height : 0, renderer: window.__speedProbe.renderer };
      })()`);

      // Continuous rest draw for 2s
      const restFps = await page.evaluate<number>(`(async () => {
        window.__speedProbe.draws.length = 0;
        const start = performance.now();
        await new Promise((res) => {
          function tick(now) {
            if (window.__mechanariaStageDraw) window.__mechanariaStageDraw();
            if (now - start >= 2000) res();
            else requestAnimationFrame(tick);
          }
          requestAnimationFrame(tick);
        });
        return (window.__speedProbe.draws.length * 1000) / 2000;
      })()`);

      // Play spin + big win
      await page.keyboard.press("Space");
      await page.waitForTimeout(1500);
      await page.evaluate(`window.__speedProbe.draws.length = 0`);
      await page.keyboard.press("Space");
      await page.waitForTimeout(2500);
      const peakFps = await page.evaluate<number>(`(() => {
        const d = window.__speedProbe.draws;
        if (d.length < 2) return 0;
        return ((d.length - 1) * 1000) / Math.max(1, d[d.length - 1] - d[0]);
      })()`);
      await page.close();

      const after4 = await measureYardstick(
        ctx,
        scr.width,
        scr.height,
        scr.dpr,
        4,
      );
      const after6 = await measureYardstick(
        ctx,
        scr.width,
        scr.height,
        scr.dpr,
        6,
      );

      const restYardstickFps = (before4 + after4) / 2;
      const peakYardstickFps = (before6 + after6) / 2;

      const report = analyzePart2({
        restFps,
        restYardstickFps,
        peakFps,
        peakYardstickFps,
      });
      if (!report.pass) allPass = false;
      console.log(
        `[${scr.label}] ${report.pass ? "PASS" : "FAIL"} | SW: ${canvasInfo.renderer} | canvas: ${canvasInfo.cw}x${canvasInfo.ch} | rest: ${restFps.toFixed(1)} vs ${restYardstickFps.toFixed(1)} (${(report.restRatio * 100).toFixed(1)}%) | peak: ${peakFps.toFixed(1)} vs ${peakYardstickFps.toFixed(1)} (${(report.peakRatio * 100).toFixed(1)}%)`,
      );
      if (!report.pass) {
        for (const r of report.reasons) console.log(`  reason: ${r}`);
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  return allPass;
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
  let ok = true;
  if (!values.part || values.part === "1") {
    if (!(await runPart1(url))) ok = false;
  }
  if (!values.part || values.part === "2") {
    if (!(await runPart2(url))) ok = false;
  }
  if (!ok) process.exitCode = 1;
} finally {
  await stack?.stop();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
}
