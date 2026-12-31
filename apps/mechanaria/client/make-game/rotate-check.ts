import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Page } from "@playwright/test";
import { engineFields } from "mechanaria-engine-core/engine";
import sharp from "sharp";

const repoRoot = resolve(import.meta.dirname, "../../../..");
const defaultClientPort = Number(
  process.env["MECHANARIA_CLIENT_E2E_PORT"] ?? "5650",
);
const defaultServerPort = Number(
  process.env["MECHANARIA_SERVER_E2E_PORT"] ?? "5651",
);
const ansiPattern = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const MAX_TIME_DELTA_MS = 17;
const MAX_PIXEL_DELTA = 2;
const DEFAULT_MAX_ROUND_MS = 600_000;
const STEP_MS = 500;
const SETTLE_MS = 5000;

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

export const ROTATE_SIZE_PAIRS: readonly (readonly [
  ViewportSize,
  ViewportSize,
])[] = [
  [
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ],
  [
    { width: 768, height: 1024 },
    { width: 1280, height: 720 },
  ],
];

export interface RecordedStepEvent {
  readonly atMs: number;
  readonly cursor: unknown;
  readonly lifecycle: unknown;
  readonly win: unknown;
  readonly balance: unknown;
  readonly grid: unknown;
}

export interface RecordedSoundEvent {
  readonly sound: string;
  readonly atMs: number;
}

export interface RotateRunRecord {
  readonly steps: readonly RecordedStepEvent[];
  readonly finalModel: Readonly<Record<string, unknown>>;
  readonly sounds: readonly RecordedSoundEvent[];
  readonly requests: readonly string[];
  readonly sameCanvas: boolean;
  readonly reachedIdle: boolean;
  readonly elapsedMs: number;
  readonly consoleErrors: readonly string[];
  readonly pageErrors: readonly string[];
  readonly failedRequests: readonly string[];
  readonly restLayout: ViewportSize;
}

export interface PictureCheck {
  readonly different: number;
  readonly largest: number;
  readonly blankOrBlack: boolean;
  readonly savedDir?: string;
}

interface RawSoundEvent {
  readonly lengthMs: number;
  readonly atMs: number;
}

declare global {
  var __rotateSteps: RecordedStepEvent[] | undefined;
  var __rotateSounds: RawSoundEvent[] | undefined;
  var __rotateRoundStart: number | undefined;
  var __rotateGame:
    { readonly model: { read(field: string): unknown } } | undefined;
  var __rotateSameCanvas: (() => boolean) | undefined;
  var __rotateCanvasSize:
    | (() => { readonly width: number; readonly height: number } | null)
    | undefined;
  var __rotateSetCanvasOnly: ((only: boolean) => void) | undefined;
}

export function formatViewport({ width, height }: ViewportSize): string {
  return `${width} x ${height}`;
}

function fmtMs(ms: number): string {
  return `${Math.round(ms).toLocaleString("en-US")} ms`;
}

function stepSignature(step: RecordedStepEvent): string {
  return JSON.stringify({
    cursor: step.cursor,
    lifecycle: step.lifecycle,
    win: step.win,
    balance: step.balance,
    grid: step.grid,
  });
}

function findRequestDifference(
  baseline: readonly string[],
  rotated: readonly string[],
): string | undefined {
  const max = Math.max(baseline.length, rotated.length);
  for (let i = 0; i < max; i += 1) {
    const b = baseline[i];
    const t = rotated[i];
    if (b === t) continue;
    if (b === undefined && t !== undefined) {
      return `unexpected request ${t} after rotating`;
    }
    if (t === undefined && b !== undefined) {
      return `missing request ${b} after rotating`;
    }
    return `request #${i + 1} was ${t} instead of ${b} after rotating`;
  }
  return undefined;
}

function findStepDifference(
  baseline: readonly RecordedStepEvent[],
  rotated: readonly RecordedStepEvent[],
): string | undefined {
  const max = Math.max(baseline.length, rotated.length);
  for (let i = 0; i < max; i += 1) {
    const b = baseline[i];
    const t = rotated[i];
    if (b !== undefined && t === undefined) {
      return `step #${i + 1} (cursor ${String(b.cursor)}) was missing after rotation at ${fmtMs(b.atMs)}`;
    }
    if (b === undefined && t !== undefined) {
      return `extra step #${i + 1} (cursor ${String(t.cursor)}) appeared after rotation at ${fmtMs(t.atMs)}`;
    }
    if (b !== undefined && t !== undefined) {
      const bSig = stepSignature(b);
      const tSig = stepSignature(t);
      if (bSig !== tSig) {
        const nextB = baseline[i + 1];
        if (nextB !== undefined && stepSignature(nextB) === tSig) {
          return `step #${i + 1} (cursor ${String(b.cursor)}) was missing after rotation at ${fmtMs(b.atMs)}`;
        }
        const nextT = rotated[i + 1];
        if (nextT !== undefined && stepSignature(nextT) === bSig) {
          return `extra step #${i + 1} (cursor ${String(t.cursor)}) appeared after rotation at ${fmtMs(t.atMs)}`;
        }
        return `step #${i + 1} differed after rotation at ${fmtMs(t.atMs)} (cursor ${String(t.cursor)} vs ${String(b.cursor)})`;
      }
      if (Math.abs(t.atMs - b.atMs) > MAX_TIME_DELTA_MS) {
        return `step #${i + 1} (cursor ${String(t.cursor)}) shifted after rotation: came at ${fmtMs(t.atMs)} instead of ${fmtMs(b.atMs)}`;
      }
    }
  }
  return undefined;
}

function findSoundDifference(
  baseline: readonly RecordedSoundEvent[],
  rotated: readonly RecordedSoundEvent[],
): string | undefined {
  const baseCounts = new Map<string, number>();
  for (const { sound } of baseline) {
    baseCounts.set(sound, (baseCounts.get(sound) ?? 0) + 1);
  }
  const rotatedCounts = new Map<string, number>();
  for (const { sound } of rotated) {
    rotatedCounts.set(sound, (rotatedCounts.get(sound) ?? 0) + 1);
  }
  for (const [sound, count] of rotatedCounts) {
    const baseCount = baseCounts.get(sound) ?? 0;
    if (count > baseCount) {
      const extra = rotated.filter((s) => s.sound === sound)[baseCount];
      const at = extra ? ` at ${fmtMs(extra.atMs)}` : "";
      return `the sound ${sound} came once more after rotation${at}`;
    }
  }
  for (const [sound, baseCount] of baseCounts) {
    const count = rotatedCounts.get(sound) ?? 0;
    if (count < baseCount) {
      const missing = baseline.filter((s) => s.sound === sound)[count];
      const at = missing ? ` at ${fmtMs(missing.atMs)}` : "";
      return `the sound ${sound} was missing after rotation${at}`;
    }
  }
  for (let i = 0; i < baseline.length; i += 1) {
    const b = baseline[i]!;
    const t = rotated[i]!;
    if (b.sound !== t.sound) {
      return `sound #${i + 1} was ${t.sound} instead of ${b.sound} at ${fmtMs(t.atMs)}`;
    }
    if (Math.abs(t.atMs - b.atMs) > MAX_TIME_DELTA_MS) {
      return `the sound ${t.sound} shifted after rotation: came at ${fmtMs(t.atMs)} instead of ${fmtMs(b.atMs)}`;
    }
  }
  return undefined;
}

export function compareRotateRuns(
  roundName: string,
  size: ViewportSize,
  baseline: RotateRunRecord,
  rotated: RotateRunRecord,
  pictureCheck: PictureCheck,
): string | undefined {
  const prefix = `round ${roundName}, ${formatViewport(size)}:`;
  if (!rotated.sameCanvas) {
    return `${prefix} the canvas element was replaced during rotation`;
  }
  if (baseline.consoleErrors.length > 0) {
    return `${prefix} console error in straight run: ${baseline.consoleErrors[0]}`;
  }
  if (rotated.consoleErrors.length > 0) {
    return `${prefix} console error after rotating: ${rotated.consoleErrors[0]}`;
  }
  if (baseline.pageErrors.length > 0) {
    return `${prefix} page error in straight run: ${baseline.pageErrors[0]}`;
  }
  if (rotated.pageErrors.length > 0) {
    return `${prefix} page error after rotating: ${rotated.pageErrors[0]}`;
  }
  if (baseline.failedRequests.length > 0) {
    return `${prefix} failed request in straight run: ${baseline.failedRequests[0]}`;
  }
  if (rotated.failedRequests.length > 0) {
    return `${prefix} failed request after rotating: ${rotated.failedRequests[0]}`;
  }
  if (!baseline.reachedIdle) {
    return `${prefix} the round did not reach idle in the straight run within ${fmtMs(baseline.elapsedMs)}`;
  }
  if (!rotated.reachedIdle) {
    return `${prefix} the round did not reach idle after rotating within ${fmtMs(rotated.elapsedMs)}`;
  }
  const requestDiff = findRequestDifference(
    baseline.requests,
    rotated.requests,
  );
  if (requestDiff) {
    return `${prefix} ${requestDiff}`;
  }
  const stepDiff = findStepDifference(baseline.steps, rotated.steps);
  if (stepDiff) {
    return `${prefix} ${stepDiff}`;
  }
  if (
    JSON.stringify(rotated.finalModel) !== JSON.stringify(baseline.finalModel)
  ) {
    return `${prefix} final model values differed after rotating`;
  }
  const soundDiff = findSoundDifference(baseline.sounds, rotated.sounds);
  if (soundDiff) {
    return `${prefix} ${soundDiff}`;
  }
  const savedNote = pictureCheck.savedDir
    ? ` (pictures saved in ${pictureCheck.savedDir})`
    : "";
  if (pictureCheck.blankOrBlack) {
    return `${prefix} the picture at rest is empty or all black${savedNote}`;
  }
  if (pictureCheck.different > 0 && pictureCheck.largest > MAX_PIXEL_DELTA) {
    return `${prefix} the picture at rest differs from opening in that layout (${pictureCheck.different} pixel(s), max delta ${pictureCheck.largest})${savedNote}`;
  }
  return undefined;
}

export async function isImageBlankOrBlack(png: Buffer): Promise<boolean> {
  const { data, info } = await sharp(png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.width === 0 || info.height === 0) return true;
  const r0 = data[0] ?? 0;
  const g0 = data[1] ?? 0;
  const b0 = data[2] ?? 0;
  let uniform = true;
  let allBlack = true;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] ?? 0;
    const g = data[i + 1] ?? 0;
    const b = data[i + 2] ?? 0;
    if (r > 0 || g > 0 || b > 0) allBlack = false;
    if (r !== r0 || g !== g0 || b !== b0) uniform = false;
    if (!allBlack && !uniform) return false;
  }
  return allBlack || uniform;
}

async function comparePictures(
  ours: Buffer,
  theirs: Buffer,
): Promise<{ readonly different: number; readonly largest: number }> {
  const [one, other] = await Promise.all([
    sharp(ours).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(theirs).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
  ]);
  if (
    one.info.width !== other.info.width ||
    one.info.height !== other.info.height
  ) {
    return {
      different: Math.max(
        one.info.width * one.info.height,
        other.info.width * other.info.height,
      ),
      largest: 255,
    };
  }
  let different = 0;
  let largest = 0;
  const pixels = one.info.width * one.info.height;
  for (let i = 0; i < pixels; i += 1) {
    let diff = 0;
    for (let c = 0; c < 4; c += 1) {
      const idx = i * 4 + c;
      const apart = Math.abs((one.data[idx] ?? 0) - (other.data[idx] ?? 0));
      if (apart > diff) diff = apart;
    }
    if (diff > 0) different += 1;
    if (diff > largest) largest = diff;
  }
  return { different, largest };
}

/** Saves baseline, rotated, and highlighted visual diff PNGs for a failing picture check. */
export async function saveFailurePictures(
  dir: string,
  baselinePng: Buffer,
  rotatedPng: Buffer,
): Promise<void> {
  await mkdir(dir, { recursive: true });
  const [one, other] = await Promise.all([
    sharp(baselinePng)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true }),
    sharp(rotatedPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
  ]);
  const width = Math.max(1, one.info.width, other.info.width);
  const height = Math.max(1, one.info.height, other.info.height);
  const diffBuf = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dst = (y * width + x) * 4;
      const inOne = x < one.info.width && y < one.info.height;
      const inOther = x < other.info.width && y < other.info.height;
      if (!inOne || !inOther) {
        diffBuf[dst] = 255;
        diffBuf[dst + 1] = 0;
        diffBuf[dst + 2] = 255;
        diffBuf[dst + 3] = 255;
        continue;
      }
      const idxOne = (y * one.info.width + x) * 4;
      const idxOther = (y * other.info.width + x) * 4;
      let apart = 0;
      for (let c = 0; c < 4; c += 1) {
        const delta = Math.abs(
          (one.data[idxOne + c] ?? 0) - (other.data[idxOther + c] ?? 0),
        );
        if (delta > apart) apart = delta;
      }
      if (apart > MAX_PIXEL_DELTA) {
        diffBuf[dst] = 255;
        diffBuf[dst + 1] = 0;
        diffBuf[dst + 2] = 0;
        diffBuf[dst + 3] = 255;
      } else if (apart > 0) {
        diffBuf[dst] = 255;
        diffBuf[dst + 1] = 220;
        diffBuf[dst + 2] = 0;
        diffBuf[dst + 3] = 255;
      } else {
        diffBuf[dst] = (one.data[idxOne] ?? 0) >> 2;
        diffBuf[dst + 1] = (one.data[idxOne + 1] ?? 0) >> 2;
        diffBuf[dst + 2] = (one.data[idxOne + 2] ?? 0) >> 2;
        diffBuf[dst + 3] = 255;
      }
    }
  }
  await Promise.all([
    sharp(baselinePng).toFile(join(dir, "baseline.png")),
    sharp(rotatedPng).toFile(join(dir, "rotated.png")),
    sharp(diffBuf, { raw: { width, height, channels: 4 } })
      .png()
      .toFile(join(dir, "diff.png")),
  ]);
}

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

async function startServer(
  gameFolder: string,
  dataDir: string,
  serverPort: number,
  rounds: string,
) {
  await mkdir(dataDir, { recursive: true });
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  delete childEnv["NODE_ENV"];
  const proc = spawn(
    process.execPath,
    [
      "apps/mechanaria/server/src/played.test-support.ts",
      "--game",
      gameFolder,
      "--data",
      dataDir,
      "--port",
      String(serverPort),
      "--rounds",
      rounds,
    ],
    { cwd: repoRoot, env: childEnv, stdio: ["ignore", "pipe", "pipe"] },
  );
  try {
    await waitForOutput(proc, /http:\/\/127\.0\.0\.1:/);
  } catch (error) {
    proc.kill();
    throw error;
  }
  return {
    async stop() {
      if (proc.exitCode !== null || proc.signalCode !== null) return;
      const exited = new Promise<void>((res) => proc.once("exit", () => res()));
      proc.kill();
      await Promise.race([
        exited,
        new Promise<void>((res) => setTimeout(res, 2000)),
      ]);
    },
  };
}

async function startClient(
  gameFolder: string,
  clientPort: number,
  serverPort: number,
) {
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  delete childEnv["NODE_ENV"];
  const proc = spawn(
    process.execPath,
    [
      "node_modules/vite/bin/vite.js",
      "--port",
      String(clientPort),
      "--bypass-lock",
    ],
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
    await waitForOutput(proc, new RegExp(`127\\.0\\.0\\.1:${clientPort}`));
  } catch (error) {
    proc.kill();
    throw error;
  }
  return {
    url: `http://127.0.0.1:${clientPort}/`,
    async stop() {
      proc.kill();
      await new Promise((r) => setTimeout(r, 300));
    },
  };
}

function listRecordedRounds(gameFolder: string): string[] {
  const roundsDir = join(gameFolder, "math", "rounds");
  if (!existsSync(roundsDir)) {
    throw new Error(`No recorded rounds directory at ${roundsDir}`);
  }
  const names = readdirSync(roundsDir)
    .filter((file) => file.endsWith(".json"))
    .map((file) => basename(file, ".json"))
    .sort();
  if (names.length === 0) {
    throw new Error(`No recorded rounds found in ${roundsDir}`);
  }
  return names;
}

const speakerInitScript = `
  globalThis.__rotateSounds = [];
  globalThis.__rotateRoundStart = 0;
  const start = Reflect.get(AudioBufferSourceNode.prototype, "start");
  Reflect.set(AudioBufferSourceNode.prototype, "start", function (...given) {
    const duration = (this.buffer && this.buffer.duration) || 0;
    globalThis.__rotateSounds.push({
      lengthMs: Math.round(duration * 1000),
      atMs: Math.round(Date.now() - (globalThis.__rotateRoundStart || 0)),
    });
    return Reflect.apply(start, this, given);
  });
  // End wall-clock CSS transitions on page chrome/round overlays so held-clock comparisons are exact.
  const disableCssTransitions = () => {
    if (document.getElementById("rotate-check-no-transitions")) return;
    const style = document.createElement("style");
    style.id = "rotate-check-no-transitions";
    style.textContent = "*, *::before, *::after { transition-duration: 0s !important; transition-delay: 0s !important; }";
    (document.head || document.documentElement).append(style);
  };
  if (document.documentElement) disableCssTransitions();
  document.addEventListener("DOMContentLoaded", disableCssTransitions, { once: true });
  globalThis.__rotateSetCanvasOnly = (only) => {
    const existing = document.getElementById("rotate-check-canvas-only");
    if (!only) {
      existing?.remove();
      for (const el of document.querySelectorAll("[data-rotate-hide]")) {
        el.removeAttribute("data-rotate-hide");
      }
      for (const el of document.querySelectorAll("[data-rotate-keep]")) {
        el.removeAttribute("data-rotate-keep");
      }
      return;
    }
    const canvas = document.querySelector("canvas");
    if (!canvas) return;
    const keep = new Set();
    for (let el = canvas; el; el = el.parentElement) keep.add(el);
    if (!existing) {
      const style = document.createElement("style");
      style.id = "rotate-check-canvas-only";
      style.textContent =
        "html, body, [data-rotate-keep] { background: transparent !important; background-image: none !important; } " +
        "[data-rotate-hide] { visibility: hidden !important; }";
      (document.head || document.documentElement).append(style);
    }
    for (const el of keep) {
      if (el !== canvas) el.setAttribute("data-rotate-keep", "");
    }
    for (const el of document.body.querySelectorAll("*")) {
      if (!keep.has(el)) el.setAttribute("data-rotate-hide", "");
    }
  };
`;

const FIXED_EPOCH = 1_700_000_000_000;

async function readSoundsInOrder(
  page: Page,
  sounds: Readonly<Record<string, { readonly seconds: number }>>,
): Promise<readonly RecordedSoundEvent[]> {
  const ids = new Map(
    Object.entries(sounds).map(([id, { seconds }]) => [
      Math.round(seconds * 1000),
      id,
    ]),
  );
  const raw = await page.evaluate(() => globalThis.__rotateSounds ?? []);
  return raw.map(({ lengthMs, atMs }) => ({
    sound: ids.get(lengthMs) ?? `${lengthMs} ms`,
    atMs,
  }));
}

/** Polls a condition from Node so a paused Playwright fake clock cannot stall re-checks. */
async function waitUntil(
  check: () => Promise<boolean>,
  label: string,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`Timed out after ${timeoutMs} ms waiting for ${label}.`);
}

/** Captures the game canvas alone, hiding page overlays and backgrounds around or above it. */
async function screenshotCanvasOnly(page: Page): Promise<Buffer> {
  await page.evaluate(() => globalThis.__rotateSetCanvasOnly?.(true));
  try {
    return await page
      .locator("canvas")
      .screenshot({ animations: "disabled", omitBackground: true });
  } finally {
    await page.evaluate(() => globalThis.__rotateSetCanvasOnly?.(false));
  }
}

async function waitForCanvasSize(page: Page, size: ViewportSize) {
  await waitUntil(
    () =>
      page.evaluate(({ width, height }) => {
        const got = globalThis.__rotateCanvasSize?.();
        return (
          got !== null &&
          got !== undefined &&
          got.width === width &&
          got.height === height
        );
      }, size),
    `canvas size ${formatViewport(size)}`,
  );
}

interface PageCollectors {
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  readonly failedRequests: string[];
  readonly roundRequests: string[];
  setCapturingRequests(active: boolean): void;
  resetRound(): void;
}

async function openInstrumentedPage(
  page: Page,
  url: string,
  size: ViewportSize,
  injectFaultScript?: string,
): Promise<PageCollectors> {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];
  const roundRequests: string[] = [];
  let capturingRequests = false;

  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("requestfailed", (req) => {
    const urlObj = new URL(req.url());
    failedRequests.push(
      `${req.method()} ${urlObj.pathname} (${req.failure()?.errorText ?? "failed"})`,
    );
  });
  page.on("request", (req) => {
    if (!capturingRequests) return;
    const raw = req.url();
    if (!raw.startsWith("http://") && !raw.startsWith("https://")) return;
    const urlObj = new URL(raw);
    roundRequests.push(`${req.method()} ${urlObj.pathname}`);
  });

  // Pause the fake clock before viewport/script/route setup and navigation so zero
  // real wall-clock time leaks into performance.now() or shifts rAF phase on slow machines.
  await page.clock.pauseAt(FIXED_EPOCH);
  await page.setViewportSize(size);
  await page.addInitScript({ content: speakerInitScript });
  if (injectFaultScript) {
    await page.addInitScript({ content: injectFaultScript });
  }
  await page.route(
    (u) => u.pathname === "/src/index.ts",
    (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: [
          'import { loadPageGame } from "/src/game-files.ts";',
          'import { openGame } from "/src/open-game.ts";',
          "globalThis.__rotateSteps = [];",
          "globalThis.__rotateRoundStart = 0;",
          "const game = await openGame(document, loadPageGame(document));",
          'if (!game) throw new Error("Game failed to open.");',
          "globalThis.__rotateGame = game;",
          'const canvas = document.querySelector("canvas");',
          'globalThis.__rotateSameCanvas = () => canvas !== null && canvas === document.querySelector("canvas");',
          'globalThis.__rotateCanvasSize = () => { const c = document.querySelector("canvas"); return c ? { width: c.clientWidth, height: c.clientHeight } : null; };',
          "const readSnap = () => ({",
          "  atMs: Math.round(Date.now() - (globalThis.__rotateRoundStart || 0)),",
          '  cursor: game.model.read("round.cursor"),',
          '  lifecycle: game.model.read("lifecycle"),',
          '  win: game.model.read("shown.win"),',
          '  balance: game.model.read("shown.balance"),',
          '  grid: game.model.read("shown.grid"),',
          "});",
          'game.model.subscribe(["round.cursor"], () => {',
          "  globalThis.__rotateSteps.push(readSnap());",
          "});",
        ].join("\n"),
      }),
  );
  const ready = page.waitForResponse(
    (res) => new URL(res.url()).pathname === "/api/session" && res.ok(),
  );
  await page.goto(url);
  await ready;
  await waitUntil(
    () =>
      page.evaluate(
        () => globalThis.__rotateGame?.model.read("lifecycle") === "idle",
      ),
    "game to reach idle",
  );
  // Let nextPaint finish (2 frames) so the loader starts finishing, then snap past
  // its >2000 ms progress jump, 480 ms hold, and 600 ms fade.
  await page.clock.runFor(40);
  await page.clock.fastForward(2500);
  await page.clock.fastForward(600);
  await page.clock.fastForward(700);
  await page.clock.runFor(16);
  await waitForCanvasSize(page, size);
  return {
    consoleErrors,
    pageErrors,
    failedRequests,
    roundRequests,
    setCapturingRequests(active) {
      capturingRequests = active;
    },
    resetRound() {
      roundRequests.length = 0;
    },
  };
}

interface RoundCapture {
  readonly record: RotateRunRecord;
  readonly restPng: Buffer;
}

export async function runRotateCheck(options: {
  readonly gameFolder: string;
  readonly clientPort?: number;
  readonly serverPort?: number;
  readonly rounds?: readonly string[];
  readonly sizePairs?: readonly (readonly [ViewportSize, ViewportSize])[];
  readonly directions?: readonly (readonly [ViewportSize, ViewportSize])[];
  readonly maxRoundMs?: number;
  readonly injectFaultScript?: string;
  readonly injectFaultScripts?: readonly string[];
  readonly artifactsDir?: string;
  readonly cpuThrottleRate?: number;
  readonly log?: (line: string) => void;
}): Promise<{ readonly ok: boolean; readonly lines: readonly string[] }> {
  const gameFolder = resolve(options.gameFolder);
  const clientPort = options.clientPort ?? defaultClientPort;
  const serverPort = options.serverPort ?? defaultServerPort;
  const log = options.log ?? ((line: string) => console.log(line));
  const roundNames = options.rounds ?? listRecordedRounds(gameFolder);
  const sizePairs = options.sizePairs ?? ROTATE_SIZE_PAIRS;
  const directions: readonly (readonly [ViewportSize, ViewportSize])[] =
    options.directions ??
    sizePairs.flatMap(([sizeA, sizeB]) => [
      [sizeB, sizeA] as const,
      [sizeA, sizeB] as const,
    ]);
  const maxRoundMs = options.maxRoundMs ?? DEFAULT_MAX_ROUND_MS;
  const envThrottle = Number(
    process.env["MECHANARIA_ROTATE_CPU_THROTTLE"] ?? "1",
  );
  const cpuThrottleRate =
    options.cpuThrottleRate ??
    (Number.isFinite(envThrottle) && envThrottle > 1 ? envThrottle : 1);
  const manifest = JSON.parse(
    readFileSync(join(gameFolder, "assets", "manifest.json"), "utf8"),
  ) as {
    readonly sounds: Readonly<Record<string, { readonly seconds: number }>>;
  };

  const tempDir = await mkdtemp(join(tmpdir(), "mechanaria-rotate-check-"));
  let artifactRoot: string | undefined;
  let client: Awaited<ReturnType<typeof startClient>> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const lines: string[] = [];
  let allOk = true;
  let sessionId = 0;

  try {
    client = await startClient(gameFolder, clientPort, serverPort);
    browser = await chromium.launch({
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    });
    const playSession = async (
      startSize: ViewportSize,
      restSize: ViewportSize,
      otherSize: ViewportSize | undefined,
      faultScript: string | undefined,
    ): Promise<Map<string, RoundCapture>> => {
      const id = ++sessionId;
      const dataDir = join(tempDir, `session-${id}`);
      let server: Awaited<ReturnType<typeof startServer>> | undefined;
      let context:
        | Awaited<ReturnType<NonNullable<typeof browser>["newContext"]>>
        | undefined;
      let page: Page | undefined;
      const captures = new Map<string, RoundCapture>();
      try {
        server = await startServer(
          gameFolder,
          dataDir,
          serverPort,
          roundNames.join(","),
        );
        // Each session gets its own context with fixed deviceScaleFactor: 1 so sharpness stays
        // constant (no adaptive step-down on slow hosts) and the paused fake clock starts at 0 ms.
        context = await browser!.newContext({ deviceScaleFactor: 1 });
        page = await context.newPage();
        if (cpuThrottleRate > 1) {
          const cdp = await context.newCDPSession(page);
          await cdp.send("Emulation.setCPUThrottlingRate", {
            rate: cpuThrottleRate,
          });
        }
        const collectors = await openInstrumentedPage(
          page,
          client!.url,
          startSize,
          faultScript,
        );

        let currentSize = startSize;
        const modelFields = [
          ...Object.keys(engineFields),
          "chosen.bet",
          "shown.grid",
        ];

        for (const roundName of roundNames) {
          const consoleStart = collectors.consoleErrors.length;
          const pageStart = collectors.pageErrors.length;
          const failedStart = collectors.failedRequests.length;
          const includeLoadErrors = captures.size === 0;
          collectors.resetRound();
          await page.evaluate(() => {
            globalThis.__rotateRoundStart = Date.now();
            if (globalThis.__rotateSteps) globalThis.__rotateSteps.length = 0;
            if (globalThis.__rotateSounds) globalThis.__rotateSounds.length = 0;
          });
          collectors.setCapturingRequests(true);

          const activePage = page;
          await activePage.keyboard.press("Space");
          await waitUntil(
            () =>
              activePage.evaluate(
                () =>
                  globalThis.__rotateGame?.model.read("lifecycle") ===
                  "presenting",
              ),
            `round "${roundName}" to start presenting`,
          );

          let elapsedMs = 0;
          let reachedIdle = false;
          while (elapsedMs < maxRoundMs) {
            await page.clock.runFor(STEP_MS);
            elapsedMs += STEP_MS;
            if (otherSize !== undefined) {
              currentSize =
                currentSize.width === restSize.width &&
                currentSize.height === restSize.height
                  ? otherSize
                  : restSize;
              await page.setViewportSize(currentSize);
              await waitForCanvasSize(page, currentSize);
            }
            const lifecycle = await page.evaluate(() =>
              globalThis.__rotateGame?.model.read("lifecycle"),
            );
            if (lifecycle === "idle") {
              reachedIdle = true;
              break;
            }
          }

          if (
            currentSize.width !== restSize.width ||
            currentSize.height !== restSize.height
          ) {
            currentSize = restSize;
            await page.setViewportSize(restSize);
            await waitForCanvasSize(page, restSize);
          }
          await page.clock.fastForward(SETTLE_MS);
          await page.clock.runFor(16);
          collectors.setCapturingRequests(false);

          const restPng = await screenshotCanvasOnly(page);
          const sounds = await readSoundsInOrder(page, manifest.sounds);
          const { steps, finalModel, sameCanvas } = await page.evaluate(
            (fields) => {
              const finalModel = Object.fromEntries(
                fields.map((f) => [f, globalThis.__rotateGame?.model.read(f)]),
              );
              return {
                steps: globalThis.__rotateSteps ?? [],
                finalModel,
                sameCanvas: globalThis.__rotateSameCanvas?.() ?? false,
              };
            },
            modelFields,
          );

          const record: RotateRunRecord = {
            steps,
            finalModel,
            sounds,
            requests: [...collectors.roundRequests],
            sameCanvas,
            reachedIdle,
            elapsedMs,
            consoleErrors: includeLoadErrors
              ? [...collectors.consoleErrors]
              : collectors.consoleErrors.slice(consoleStart),
            pageErrors: includeLoadErrors
              ? [...collectors.pageErrors]
              : collectors.pageErrors.slice(pageStart),
            failedRequests: includeLoadErrors
              ? [...collectors.failedRequests]
              : collectors.failedRequests.slice(failedStart),
            restLayout: restSize,
          };
          captures.set(roundName, { record, restPng });
          if (!reachedIdle) break;
        }
        return captures;
      } finally {
        await page?.close();
        await context?.close();
        await server?.stop();
      }
    };

    // Open one straight baseline game per unique resting layout across all rounds.
    const uniqueSizes = new Map<string, ViewportSize>();
    for (const [, restSize] of directions) {
      uniqueSizes.set(formatViewport(restSize), restSize);
    }
    const straightBySize = new Map<string, Map<string, RoundCapture>>();
    const straightFault = options.injectFaultScripts
      ? undefined
      : options.injectFaultScript;
    for (const [key, size] of uniqueSizes) {
      straightBySize.set(
        key,
        await playSession(size, size, undefined, straightFault),
      );
    }

    // Run each rotated direction (starting in startSize, rotating to restSize and back, ending in restSize).
    const faultRuns: readonly (string | undefined)[] =
      options.injectFaultScripts ?? [options.injectFaultScript];
    for (const faultScript of faultRuns) {
      for (const [startSize, restSize] of directions) {
        const restKey = formatViewport(restSize);
        const baseMap = straightBySize.get(restKey)!;
        const rotatedMap = await playSession(
          startSize,
          restSize,
          startSize,
          faultScript,
        );
        for (const roundName of roundNames) {
          const base = baseMap.get(roundName);
          const rotated = rotatedMap.get(roundName);
          if (!base || !rotated) {
            const line = `round ${roundName}, ${restKey}: did not run because an earlier round did not reach idle`;
            lines.push(line);
            log(line);
            allOk = false;
            continue;
          }
          const compared = await comparePictures(rotated.restPng, base.restPng);
          const blankOrBlack =
            (await isImageBlankOrBlack(base.restPng)) ||
            (await isImageBlankOrBlack(rotated.restPng));
          const pictureFailed =
            blankOrBlack ||
            (compared.different > 0 && compared.largest > MAX_PIXEL_DELTA);
          let diff = compareRotateRuns(
            roundName,
            restSize,
            base.record,
            rotated.record,
            {
              different: compared.different,
              largest: compared.largest,
              blankOrBlack,
            },
          );
          if (
            pictureFailed &&
            diff &&
            (diff.includes("empty or all black") ||
              diff.includes("differs from opening in that layout"))
          ) {
            artifactRoot ??=
              options.artifactsDir ??
              (await mkdtemp(join(tmpdir(), "mechanaria-rotate-diff-")));
            const caseSlug = `${roundName.replace(/[^a-zA-Z0-9._-]+/g, "-")}-${restSize.width}x${restSize.height}`;
            const caseDir = join(artifactRoot, caseSlug);
            await saveFailurePictures(caseDir, base.restPng, rotated.restPng);
            diff = compareRotateRuns(
              roundName,
              restSize,
              base.record,
              rotated.record,
              {
                different: compared.different,
                largest: compared.largest,
                blankOrBlack,
                savedDir: caseDir,
              },
            );
          }
          const line =
            diff ??
            `round ${roundName}, ${restKey}: ok (${rotated.record.steps.length} steps, ${rotated.record.sounds.length} sounds)`;
          lines.push(line);
          log(line);
          if (diff) allOk = false;
        }
      }
    }
  } finally {
    await browser?.close();
    await client?.stop();
    await rm(tempDir, { recursive: true, force: true });
  }

  return { ok: allOk, lines };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

if (isMainModule()) {
  const gameArg = process.argv[2];
  if (!gameArg) {
    console.error("Usage: node make-game/rotate-check.ts <game-folder>");
    process.exit(1);
  }
  const result = await runRotateCheck({ gameFolder: gameArg });
  process.exit(result.ok ? 0 : 1);
}
