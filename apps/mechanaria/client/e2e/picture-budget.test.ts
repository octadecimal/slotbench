import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { createServer as vite, type ViteDevServer } from "vite";
import { copyGame } from "./game-folder.ts";
import type {} from "./pages/picture-budget.ts";
import { createServer, freePort } from "./server.ts";
import { listenToSpeakers, soundsInOrder } from "./speakers.ts";
import { drawLess, holdTime, startRound } from "./time.ts";
import { installWebGLMeter, type WebGLMeterSnapshot } from "./webgl-meter.ts";

interface VisibleFrameCapture {
  readonly index: number;
  readonly reason: string;
  readonly width: number;
  readonly height: number;
  readonly gridW: number;
  readonly gridH: number;
  readonly gridRgba: readonly number[];
}

declare global {
  interface Window {
    __gameGl?: WebGLRenderingContext | WebGL2RenderingContext;
    __loseExt?: WEBGL_lose_context | null;
    __notifyDecodeExtra?: () => Promise<void>;
    __visibleCanvasAudit?: {
      readonly frames: () => readonly VisibleFrameCapture[];
      readonly flush: () => void;
    };
  }
}

const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);
const compactLand = { width: 480, height: 270 } as const;
const compactPort = { width: 270, height: 480 } as const;

let workerTemp: string;
let serverPort: string;
let server: ReturnType<typeof createServer> | undefined;
let s6Folder: string;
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

async function resetMeter(page: Page) {
  await page.evaluate(() => window.__mechanariaWebGLMeter!.reset());
}

async function readMeter(page: Page): Promise<WebGLMeterSnapshot> {
  return page.evaluate(() => window.__mechanariaWebGLMeter!.snapshot());
}

async function playFastRound(page: Page, skipMs?: number) {
  const raise = page.getByRole("button", {
    name: "Raise the bet",
    exact: true,
  });
  await expect(raise).toBeEnabled();
  await startRound(page);
  if (skipMs !== undefined) {
    await page.clock.runFor(skipMs);
    await page.keyboard.press("Space");
  }
  for (let i = 0; i < 60; i++) {
    await page.clock.runFor(250);
    if (await raise.isEnabled()) break;
  }
  await expect(raise).toBeEnabled();
}

interface RoundAudit {
  readonly round: number;
  readonly phase: "round" | "turn-new-size" | "turn-seen-size";
  readonly texturesCreated: number;
  readonly uploads: WebGLMeterSnapshot["uploads"];
}

function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

function assertTwentyRoundBudget(
  snap: WebGLMeterSnapshot,
  perRound: readonly RoundAudit[],
  limits: {
    readonly maxCanvases: number;
    readonly maxTexturesCreated: number;
    readonly maxNullAllocations: number;
    readonly maxCanvasUploads: number;
    readonly maxLabelCanvasHeight: number;
    readonly maxDistinctTextTexIds: number;
    readonly allowedWordPattern: RegExp;
    readonly maxCanvasUploadsForRound: (
      round: number,
      phase: RoundAudit["phase"],
    ) => number;
    readonly allowedNullRounds: ReadonlySet<number>;
    readonly allowedNewTextureRounds: ReadonlySet<number>;
  },
) {
  expect(
    snap.shadersCompiled,
    `shaders: ${JSON.stringify(snap.shaderEvents)}`,
  ).toBe(0);
  expect(snap.programsLinked, "programs linked during 20 rounds").toBe(0);
  expect(
    snap.canvasesCreated,
    "canvases created during 20 rounds",
  ).toBeLessThanOrEqual(limits.maxCanvases);
  expect(snap.highSmoothingCalls, "high smoothing during 20 rounds").toEqual(
    [],
  );

  // 1. No non-label, non-null GPU uploads (no ImageBitmap / typed-array / OffscreenCanvas uploads).
  const nonLabelUploads = snap.uploads.filter(
    (u) => u.sourceKind !== "HTMLCanvas" && u.sourceKind !== "null",
  );
  expect(nonLabelUploads, "unexpected non-label GPU uploads").toEqual([]);

  // 2. Empty (null) GPU allocations: only allowed for named one-time pooled render targets
  //    (power-of-two size, only on initial/new-size rounds, never in steady-state rounds like round 7).
  const nullUploads = snap.uploads.filter((u) => u.sourceKind === "null");
  expect(
    nullUploads.length,
    `unexpected empty (null) GPU allocations: ${JSON.stringify(nullUploads)}`,
  ).toBeLessThanOrEqual(limits.maxNullAllocations);
  for (const u of nullUploads) {
    expect(
      isPowerOfTwo(u.width) && isPowerOfTwo(u.height),
      `empty (null) allocation ${u.width}x${u.height} (texId=${u.texId}) is not a pooled power-of-two target`,
    ).toBe(true);
  }
  for (const entry of perRound) {
    const roundNulls = entry.uploads.filter((u) => u.sourceKind === "null");
    if (
      roundNulls.length > 0 &&
      entry.phase !== "turn-new-size" &&
      !limits.allowedNullRounds.has(entry.round)
    ) {
      expect(
        roundNulls,
        `round ${entry.round} (${entry.phase}) made unexpected empty (null) allocation(s): ${roundNulls.map((u) => `${u.width}x${u.height}`).join(", ")}`,
      ).toEqual([]);
    }
  }

  // 3. Total and per-round WebGL textures created: only changing-word label textures and
  //    allowed one-time new-size targets may create a texture; steady-state rounds must create 0.
  expect(
    snap.texturesCreated,
    `textures created during 20 rounds (${snap.texturesCreated} > ${limits.maxTexturesCreated}); per-round non-zero: ${JSON.stringify(
      perRound
        .filter((r) => r.texturesCreated > 0)
        .map((r) => ({
          round: r.round,
          phase: r.phase,
          texturesCreated: r.texturesCreated,
          uploads: r.uploads.map(
            (u) => `${u.sourceKind}:${u.width}x${u.height}`,
          ),
        })),
    )}`,
  ).toBeLessThanOrEqual(limits.maxTexturesCreated);
  const uploadedTexIds = new Set(snap.uploads.map((u) => u.texId));
  expect(
    snap.texturesCreated,
    "texturesCreated must not exceed uploaded texture count (no stray unuploaded createTexture calls)",
  ).toBeLessThanOrEqual(uploadedTexIds.size);
  for (const entry of perRound) {
    if (
      entry.texturesCreated > 0 &&
      entry.phase !== "turn-new-size" &&
      !limits.allowedNewTextureRounds.has(entry.round)
    ) {
      expect(
        entry.texturesCreated,
        `round ${entry.round} (${entry.phase}) unexpectedly created ${entry.texturesCreated} texture(s): ${entry.uploads.map((u) => `${u.sourceKind}:${u.width}x${u.height}`).join(", ")}`,
      ).toBe(0);
    }
  }

  // 4. Changing balance / special-win label updates (HTMLCanvas) only:
  //    identify every changing-word texture by its texId + text identity so even a small
  //    foreign 64x64 canvas uploaded into an existing texture in any round fails immediately.
  const canvasUploads = snap.uploads.filter(
    (u) => u.sourceKind === "HTMLCanvas",
  );
  expect(canvasUploads.length).toBeLessThanOrEqual(limits.maxCanvasUploads);
  const textTexIds = new Set<number>();
  for (const entry of perRound) {
    const roundCanvas = entry.uploads.filter(
      (u) => u.sourceKind === "HTMLCanvas",
    );
    for (const u of roundCanvas) {
      expect(
        u.texRole,
        `round ${entry.round} (${entry.phase}) uploaded HTMLCanvas ${u.width}x${u.height} (text="${u.drawnText}") into non-label texture texId=${u.texId}`,
      ).toBe("text");
      expect(
        u.drawnText,
        `round ${entry.round} (${entry.phase}) uploaded foreign HTMLCanvas ${u.width}x${u.height} into texId=${u.texId} with unexpected text "${u.drawnText}"`,
      ).toMatch(limits.allowedWordPattern);
      expect(
        u.height,
        `round ${entry.round} (${entry.phase}) uploaded oversized HTMLCanvas ${u.width}x${u.height} into texId=${u.texId} (max label height ${limits.maxLabelCanvasHeight})`,
      ).toBeLessThanOrEqual(limits.maxLabelCanvasHeight);
      textTexIds.add(u.texId);
    }
    const maxForRound = limits.maxCanvasUploadsForRound(
      entry.round,
      entry.phase,
    );
    expect(
      roundCanvas.length,
      `round ${entry.round} (${entry.phase}) made ${roundCanvas.length} HTMLCanvas upload(s), expected <= ${maxForRound}: ${roundCanvas.map((u) => `${u.fn}:${u.width}x${u.height}@tex${u.texId}`).join(", ")}`,
    ).toBeLessThanOrEqual(maxForRound);
  }
  expect(
    textTexIds.size,
    `expected uploads only to the known changing-word texture identities (<= ${limits.maxDistinctTextTexIds}), saw ${textTexIds.size}: [${[...textTexIds].join(", ")}]`,
  ).toBeLessThanOrEqual(limits.maxDistinctTextTexIds);
}

test.describe("picture budget and preload", () => {
  test.beforeAll(async ({ browserName }, info) => {
    void browserName;
    workerTemp = await mkdtemp(
      join(tmpdir(), `mechanaria-budget-w${info.workerIndex}-`),
    );
    serverPort = String(await freePort());
    s6Folder = await copyGame(workerTemp, "sample-six");
    plFolder = await copyGame(workerTemp, "pocket-lines");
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

  test("20 rounds of Sample Six with every win size, special win, look change, turns, and skip compile no shaders and upload only changing balance labels", async ({
    page,
  }) => {
    const rounds = [
      "loss",
      "small-win",
      "line-win",
      "big-win",
      "feature",
      "loss",
      "small-win",
      "big-win",
      "feature",
      "line-win",
      "loss",
      "small-win",
      "line-win",
      "big-win",
      "feature",
      "loss",
      "small-win",
      "big-win",
      "feature",
      "loss",
    ].join(",");
    await startGameServer(s6Folder, rounds);
    const url = await clientUrl(s6Folder, "s6");
    await page.clock.install();
    await installWebGLMeter(page);
    await page.setViewportSize(compactLand);
    await page.goto(url);
    await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
    await holdTime(page);
    await drawLess(page);
    await resetMeter(page);

    const perRound: RoundAudit[] = [];
    for (let i = 0; i < 20; i++) {
      if (i === 5) {
        const before = await readMeter(page);
        await page.setViewportSize(compactPort);
        await page.clock.runFor(64);
        const after = await readMeter(page);
        perRound.push({
          round: i,
          phase: "turn-new-size",
          texturesCreated: after.texturesCreated - before.texturesCreated,
          uploads: after.uploads.slice(before.uploads.length),
        });
      } else if (i === 12) {
        const before = await readMeter(page);
        await page.setViewportSize(compactLand);
        await page.clock.runFor(64);
        const after = await readMeter(page);
        perRound.push({
          round: i,
          phase: "turn-seen-size",
          texturesCreated: after.texturesCreated - before.texturesCreated,
          uploads: after.uploads.slice(before.uploads.length),
        });
      }
      const before = await readMeter(page);
      // Skip one big win (round 7) to cover skip handling in the audit too.
      await playFastRound(page, i === 7 ? 1400 : undefined);
      const after = await readMeter(page);
      perRound.push({
        round: i,
        phase: "round",
        texturesCreated: after.texturesCreated - before.texturesCreated,
        uploads: after.uploads.slice(before.uploads.length),
      });
    }

    const roundList = rounds.split(",");
    const snap = await readMeter(page);
    assertTwentyRoundBudget(snap, perRound, {
      maxCanvases: 2,
      maxTexturesCreated: 4,
      maxNullAllocations: 1,
      maxCanvasUploads: 40,
      maxLabelCanvasHeight: 128,
      maxDistinctTextTexIds: 5,
      allowedWordPattern: /^(?:€[\d,.]+|[A-Za-z][A-Za-z0-9 !+-]*)$/,
      maxCanvasUploadsForRound: (round, phase) => {
        if (phase !== "round") return 2;
        const kind = roundList[round];
        if (kind === "loss") return 1;
        if (kind === "feature") return 3;
        return 2;
      },
      allowedNullRounds: new Set([0, 5]),
      // Round 0: first balance-width change + one pooled target; round 4: first special-win word;
      // round 5 & 12: first balance update after viewport turn.
      allowedNewTextureRounds: new Set([0, 4, 5, 12]),
    });
  });

  test("20 rounds of Pocket Lines with turns and skip compile no shaders and upload only changing balance labels", async ({
    page,
  }) => {
    const rounds = Array.from({ length: 20 }, (_, i) =>
      i % 4 === 0 ? "loss" : i % 4 === 1 ? "win" : "largest-win",
    ).join(",");
    await startGameServer(plFolder, rounds);
    const url = await clientUrl(plFolder, "pl");
    await page.clock.install();
    await installWebGLMeter(page);
    await page.setViewportSize(compactPort);
    await page.goto(url);
    await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
    await holdTime(page);
    await drawLess(page);
    await resetMeter(page);

    const perRound: RoundAudit[] = [];
    for (let i = 0; i < 20; i++) {
      if (i === 6) {
        const before = await readMeter(page);
        await page.setViewportSize(compactLand);
        await page.clock.runFor(64);
        const after = await readMeter(page);
        perRound.push({
          round: i,
          phase: "turn-new-size",
          texturesCreated: after.texturesCreated - before.texturesCreated,
          uploads: after.uploads.slice(before.uploads.length),
        });
      } else if (i === 13) {
        const before = await readMeter(page);
        await page.setViewportSize(compactPort);
        await page.clock.runFor(64);
        const after = await readMeter(page);
        perRound.push({
          round: i,
          phase: "turn-seen-size",
          texturesCreated: after.texturesCreated - before.texturesCreated,
          uploads: after.uploads.slice(before.uploads.length),
        });
      }
      const before = await readMeter(page);
      await playFastRound(page, i === 9 ? 1300 : undefined);
      const after = await readMeter(page);
      perRound.push({
        round: i,
        phase: "round",
        texturesCreated: after.texturesCreated - before.texturesCreated,
        uploads: after.uploads.slice(before.uploads.length),
      });
    }

    const roundList = rounds.split(",");
    const snap = await readMeter(page);
    assertTwentyRoundBudget(snap, perRound, {
      maxCanvases: 1,
      maxTexturesCreated: 3,
      maxNullAllocations: 0,
      maxCanvasUploads: 40,
      maxLabelCanvasHeight: 128,
      maxDistinctTextTexIds: 3,
      allowedWordPattern: /^€[\d,.]+$/,
      maxCanvasUploadsForRound: (round, phase) => {
        if (phase !== "round") return 2;
        return roundList[round] === "loss" ? 1 : 2;
      },
      allowedNullRounds: new Set(),
      // Round 0: first balance-width change; rounds 6 & 13: first balance update after viewport turn.
      allowedNewTextureRounds: new Set([0, 6, 13]),
    });
  });

  test("context loss and restore rebuilds every texture and program before the first restored win", async ({
    page,
  }) => {
    await startGameServer(s6Folder, "big-win,feature");
    const url = await clientUrl(s6Folder, "s6");
    await page.clock.install();
    await installWebGLMeter(page);
    // Capture the WebGL context so we can trigger WEBGL_lose_context deterministically.
    await page.addInitScript(() => {
      const origDesc = Object.getOwnPropertyDescriptor(
        HTMLCanvasElement.prototype,
        "getContext",
      );
      const orig: unknown = origDesc?.value;
      if (typeof orig !== "function") return;
      const patched = function (
        this: HTMLCanvasElement,
        type: string,
        attrs?: unknown,
      ): unknown {
        const ctx: unknown = Reflect.apply(orig, this, [type, attrs]);
        if (
          (type === "webgl2" || type === "webgl") &&
          this.isConnected &&
          ctx instanceof WebGLRenderingContext
        ) {
          window.__gameGl = ctx;
        } else if (
          typeof WebGL2RenderingContext !== "undefined" &&
          (type === "webgl2" || type === "webgl") &&
          this.isConnected &&
          ctx instanceof WebGL2RenderingContext
        ) {
          window.__gameGl = ctx;
        }
        return ctx;
      };
      Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
        configurable: true,
        writable: true,
        value: patched,
      });
    });
    await page.setViewportSize(compactLand);
    await page.goto(url);
    await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();

    await page.evaluate(async () => {
      const gl = window.__gameGl;
      if (!gl) throw new Error("Did not capture WebGL context.");
      const ext = gl.getExtension("WEBGL_lose_context");
      if (!ext) throw new Error("WEBGL_lose_context unavailable.");
      ext.loseContext();
      await new Promise((r) => setTimeout(r, 80));
      ext.restoreContext();
      await new Promise((r) => setTimeout(r, 200));
    });

    await holdTime(page);
    await page.clock.runFor(100);
    await resetMeter(page);

    // First big win and special win right after context restore must compile/upload nothing new.
    await playFastRound(page);
    await playFastRound(page);

    const snap = await readMeter(page);
    expect(snap.shadersCompiled, "shaders after restore").toBe(0);
    expect(snap.programsLinked, "programs after restore").toBe(0);
    expect(snap.canvasesCreated, "canvases after restore").toBeLessThanOrEqual(
      1,
    );
    const nonLabelUploads = snap.uploads.filter(
      (u) => u.sourceKind !== "HTMLCanvas" && u.sourceKind !== "null",
    );
    expect(nonLabelUploads, "non-label uploads after restore").toEqual([]);
  });

  test("context lost during each loading step and restored draws whole with zero program errors", async ({
    browser,
  }) => {
    await startGameServer(plFolder, "loss");
    const url = await clientUrl(plFolder, "pl");

    // First capture a healthy reference canvas of Pocket Lines at rest to compare real colors against.
    const refCtx = await browser.newContext({ viewport: compactLand });
    const refPage = await refCtx.newPage();
    let refCanvasRaw!: {
      data: Buffer;
      width: number;
      height: number;
      channels: number;
    };
    try {
      await refPage.goto(url);
      await expect(refPage.getByRole("button", { name: "Spin" })).toBeEnabled({
        timeout: 15_000,
      });
      await new Promise((r) => setTimeout(r, 150));
      const shot = await refPage.locator("canvas").screenshot();
      const parsed = await sharp(shot)
        .resize(48, 27)
        .raw()
        .toBuffer({ resolveWithObject: true });
      refCanvasRaw = {
        data: parsed.data,
        width: parsed.info.width,
        height: parsed.info.height,
        channels: parsed.info.channels,
      };
    } finally {
      await refCtx.close();
    }

    const assertMatchesReference = async (page: Page, step: string) => {
      const shot = await page.locator("canvas").screenshot();
      const { data, info } = await sharp(shot)
        .resize(refCanvasRaw.width, refCanvasRaw.height)
        .raw()
        .toBuffer({ resolveWithObject: true });
      let diffPx = 0;
      const totalPx = info.width * info.height;
      for (let i = 0; i < data.length; i += info.channels) {
        const dr = Math.abs(data[i]! - refCanvasRaw.data[i]!);
        const dg = Math.abs(data[i + 1]! - refCanvasRaw.data[i + 1]!);
        const db = Math.abs(data[i + 2]! - refCanvasRaw.data[i + 2]!);
        if (Math.max(dr, dg, db) > 24) diffPx++;
      }
      expect(
        diffPx / totalPx,
        `step=${step} restored canvas must match healthy game colors (diffPx=${diffPx}/${totalPx})`,
      ).toBeLessThan(0.05);
    };

    // Step 1: decode-extra (uses picture-budget.html?mode=clips, which fetches extra animation PNGs
    // via decodeExtra AFTER createRenderer has already initialized WebGL).
    {
      const context = await browser.newContext({
        viewport: { width: 400, height: 240 },
      });
      const page = await context.newPage();
      try {
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        page.on("console", (msg) => {
          if (msg.type() === "error") errors.push(msg.text());
        });
        await page.addInitScript(() => {
          const origDesc = Object.getOwnPropertyDescriptor(
            HTMLCanvasElement.prototype,
            "getContext",
          );
          const orig: unknown = origDesc?.value;
          if (typeof orig !== "function") return;
          Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
            configurable: true,
            writable: true,
            value(
              this: HTMLCanvasElement,
              type: string,
              attrs?: unknown,
            ): unknown {
              const ctx: unknown = Reflect.apply(orig, this, [type, attrs]);
              if (
                (type === "webgl2" || type === "webgl") &&
                this.isConnected &&
                (ctx instanceof WebGLRenderingContext ||
                  (typeof WebGL2RenderingContext !== "undefined" &&
                    ctx instanceof WebGL2RenderingContext))
              ) {
                window.__gameGl = ctx;
                // Acquire and keep WEBGL_lose_context BEFORE loss (never overwrite with null after loss).
                if (!window.__loseExt) {
                  window.__loseExt = ctx.getExtension("WEBGL_lose_context");
                }
              }
              return ctx;
            },
          });
        });

        let releaseExtra!: () => void;
        const extraReleased = new Promise<void>((resolve) => {
          releaseExtra = resolve;
        });
        let hitExtra!: () => void;
        const extraHit = new Promise<void>((resolve) => {
          hitExtra = resolve;
        });
        let intercepted = false;
        await page.exposeFunction("__notifyDecodeExtra", async () => {
          if (!intercepted) {
            intercepted = true;
            hitExtra();
            await extraReleased;
          }
        });
        await page.addInitScript(() => {
          window.__decodeExtraGate = {
            onHit: () => window.__notifyDecodeExtra!(),
          };
        });

        await page.goto("/e2e/pages/picture-budget.html?mode=clips", {
          waitUntil: "commit",
        });
        await extraHit;
        const lostOk = await page.evaluate(() => {
          if (!window.__gameGl || !window.__loseExt) return false;
          window.__loseExt.loseContext();
          return window.__gameGl.isContextLost();
        });
        expect(lostOk, "decode-extra must lose a live WebGL context").toBe(
          true,
        );
        releaseExtra();
        await new Promise((r) => setTimeout(r, 650));
        await page.evaluate(() => {
          window.__loseExt?.restoreContext();
        });
        await expect
          .poll(() => page.evaluate(() => window.__gameGl?.isContextLost()))
          .toBe(false);
        await expect
          .poll(() => page.title(), { timeout: 15_000 })
          .toBe("Ready");
        await new Promise((r) => setTimeout(r, 150));

        const [r, g, b, a] = await page.evaluate(() =>
          window.pictureBudgetProof.sampleHeroPixel(),
        );
        expect(errors, `decode-extra errors: ${errors.join("\n")}`).toEqual([]);
        expect(a, "decode-extra hero alpha").toBeGreaterThan(200);
        expect(
          b - r,
          `decode-extra restored hero pixel expected blue (~51,102,170), got (${r},${g},${b},${a})`,
        ).toBeGreaterThan(80);
      } finally {
        await context.close();
      }
    }

    // Steps 2 & 3: motion-import and prepare-gpu on full Pocket Lines game.
    const runGameStep = async (step: "motion-import" | "prepare-gpu") => {
      const context = await browser.newContext({ viewport: compactLand });
      const page = await context.newPage();
      try {
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        page.on("console", (msg) => {
          if (msg.type() === "error") errors.push(msg.text());
        });
        await page.addInitScript((mode: string) => {
          const origDesc = Object.getOwnPropertyDescriptor(
            HTMLCanvasElement.prototype,
            "getContext",
          );
          const orig: unknown = origDesc?.value;
          if (typeof orig !== "function") return;
          Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
            configurable: true,
            writable: true,
            value(
              this: HTMLCanvasElement,
              type: string,
              attrs?: unknown,
            ): unknown {
              const ctx: unknown = Reflect.apply(orig, this, [type, attrs]);
              if (
                (type === "webgl2" || type === "webgl") &&
                this.isConnected &&
                (ctx instanceof WebGLRenderingContext ||
                  (typeof WebGL2RenderingContext !== "undefined" &&
                    ctx instanceof WebGL2RenderingContext))
              ) {
                window.__gameGl = ctx;
                // Acquire and keep WEBGL_lose_context BEFORE loss (never overwrite with null after loss).
                if (!window.__loseExt) {
                  window.__loseExt = ctx.getExtension("WEBGL_lose_context");
                }
                if (mode === "prepare-gpu") {
                  const origTex = ctx.texImage2D.bind(ctx);
                  let tripped = false;
                  ctx.texImage2D = function (...args: unknown[]) {
                    Reflect.apply(origTex, ctx, args);
                    if (!tripped) {
                      tripped = true;
                      window.__loseExt?.loseContext();
                    }
                  };
                }
              }
              return ctx;
            },
          });
        }, step);

        let hitGate!: () => void;
        const hit = new Promise<void>((resolve) => {
          hitGate = resolve;
        });
        let release!: () => void;
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        if (step === "motion-import") {
          let intercepted = false;
          await page.route(/stage\/motion\.ts/, async (route) => {
            if (!intercepted) {
              intercepted = true;
              hitGate();
              await released;
            }
            await route.continue();
          });
        }

        await page.goto(url, { waitUntil: "commit" });
        if (step === "motion-import") {
          await hit;
          const lostOk = await page.evaluate(() => {
            if (!window.__gameGl || !window.__loseExt) return false;
            window.__loseExt.loseContext();
            return window.__gameGl.isContextLost();
          });
          expect(lostOk, "motion-import must lose a live WebGL context").toBe(
            true,
          );
          release();
        } else {
          await expect
            .poll(() => page.evaluate(() => window.__gameGl?.isContextLost()), {
              timeout: 15_000,
            })
            .toBe(true);
        }

        await new Promise((r) => setTimeout(r, 650));
        await page.evaluate(() => {
          window.__loseExt?.restoreContext();
        });
        await expect
          .poll(() => page.evaluate(() => window.__gameGl?.isContextLost()), {
            timeout: 15_000,
          })
          .toBe(false);
        await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
          timeout: 15_000,
        });
        await new Promise((r) => setTimeout(r, 200));

        expect(
          errors,
          `step=${step} console/page errors: ${errors.join("\n")}`,
        ).toEqual([]);
        await assertMatchesReference(page, step);
      } finally {
        await context.close();
      }
    };

    await runGameStep("motion-import");
    await runGameStep("prepare-gpu");
  });

  test("single failed texture upload during preload is discarded so first use draws the picture whole", async ({
    page,
  }) => {
    const errors: string[] = [];
    const warnings: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "warning") warnings.push(msg.text());
    });
    await page.setViewportSize({ width: 400, height: 240 });
    await page.goto("/e2e/pages/picture-budget.html?mode=upload-fail");
    await expect
      .poll(() => {
        if (errors.length) throw new Error(errors.join("\n"));
        return page.title();
      })
      .toBe("Ready");

    expect(
      warnings.some((w) => w.includes("Texture preload")),
      `expected preload warning, got: ${warnings.join(" | ")}`,
    ).toBe(true);
    const [r, g, b, a] = await page.evaluate(() =>
      window.pictureBudgetProof.sampleHeroPixel(),
    );
    // Hero is #3366aa (51, 102, 170). If Pixi kept the half-initialized texture it renders black/bg.
    expect(a, "hero alpha").toBeGreaterThan(200);
    expect(
      b - r,
      `hero blue pixel expected (~51,102,170), got (${r},${g},${b},${a})`,
    ).toBeGreaterThan(80);
  });

  test("unseen warmup shows nothing and plays no sound during slow load with viewport turn, and a failed picture shows error instead of a hole", async ({
    page,
  }) => {
    await startGameServer(s6Folder, "loss");
    const url = await clientUrl(s6Folder, "s6");
    await listenToSpeakers(page);

    // Inspect EVERY single frame ever drawn onto the visible canvas (default framebuffer === null)
    // from page start until the first spin, capturing both before any gl.clear() wipes a frame
    // and on requestAnimationFrame so even a 0.1 ms synchronous warmup draw on the visible canvas
    // is caught and compared against the clean resting frame.
    await page.addInitScript(() => {
      const gridW = 48;
      const gridH = 27;
      const frames: VisibleFrameCapture[] = [];
      let visibleGl: WebGLRenderingContext | WebGL2RenderingContext | undefined;
      let currentFb: WebGLFramebuffer | null = null;
      let visibleDirty = false;
      let rafScheduled = false;

      const captureNow = (reason: string) => {
        if (!visibleGl || !visibleDirty || visibleGl.isContextLost()) return;
        visibleDirty = false;
        const w = visibleGl.drawingBufferWidth;
        const h = visibleGl.drawingBufferHeight;
        if (w <= 0 || h <= 0) return;
        const prevFb = currentFb;
        if (prevFb !== null) {
          visibleGl.bindFramebuffer(visibleGl.FRAMEBUFFER, null);
        }
        const raw = new Uint8Array(w * h * 4);
        visibleGl.readPixels(
          0,
          0,
          w,
          h,
          visibleGl.RGBA,
          visibleGl.UNSIGNED_BYTE,
          raw,
        );
        if (prevFb !== null) {
          visibleGl.bindFramebuffer(visibleGl.FRAMEBUFFER, prevFb);
        }
        const gridRgba: number[] = [];
        for (let gy = 0; gy < gridH; gy++) {
          const sy = Math.min(
            h - 1,
            Math.floor(((gridH - 1 - gy) * h) / gridH),
          );
          for (let gx = 0; gx < gridW; gx++) {
            const sx = Math.min(w - 1, Math.floor((gx * w) / gridW));
            const o = (sy * w + sx) * 4;
            gridRgba.push(raw[o]!, raw[o + 1]!, raw[o + 2]!, raw[o + 3]!);
          }
        }
        frames.push({
          index: frames.length,
          reason,
          width: w,
          height: h,
          gridW,
          gridH,
          gridRgba,
        });
      };

      const scheduleRafCapture = () => {
        if (rafScheduled) return;
        rafScheduled = true;
        requestAnimationFrame(() => {
          rafScheduled = false;
          captureNow("raf");
        });
      };

      const origDesc = Object.getOwnPropertyDescriptor(
        HTMLCanvasElement.prototype,
        "getContext",
      );
      const origGetContext: unknown = origDesc?.value;
      if (typeof origGetContext === "function") {
        Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
          configurable: true,
          writable: true,
          value(
            this: HTMLCanvasElement,
            type: string,
            attrs?: unknown,
          ): unknown {
            const ctx: unknown = Reflect.apply(origGetContext, this, [
              type,
              attrs,
            ]);
            if (
              (type === "webgl2" || type === "webgl") &&
              this.isConnected &&
              (ctx instanceof WebGLRenderingContext ||
                (typeof WebGL2RenderingContext !== "undefined" &&
                  ctx instanceof WebGL2RenderingContext))
            ) {
              visibleGl = ctx;
              for (const prop of ["width", "height"] as const) {
                const desc = Object.getOwnPropertyDescriptor(
                  HTMLCanvasElement.prototype,
                  prop,
                );
                if (desc?.get && desc.set) {
                  Object.defineProperty(this, prop, {
                    configurable: true,
                    get() {
                      return desc.get?.call(this) as number;
                    },
                    set(v: number) {
                      if (visibleDirty) captureNow("before-resize");
                      desc.set?.call(this, v);
                    },
                  });
                }
              }
              const origBindFb = ctx.bindFramebuffer.bind(ctx);
              ctx.bindFramebuffer = function (
                target: number,
                fb: WebGLFramebuffer | null,
              ) {
                if (
                  target === ctx.FRAMEBUFFER ||
                  target === 0x8ca9 /* DRAW_FRAMEBUFFER */
                ) {
                  currentFb = fb;
                }
                origBindFb(target, fb);
              };
              const origClear = ctx.clear.bind(ctx);
              ctx.clear = function (mask: number) {
                if (currentFb === null && visibleDirty) {
                  captureNow("before-clear");
                }
                origClear(mask);
              };
              const wrapDraw = (
                name:
                  | "drawElements"
                  | "drawArrays"
                  | "drawElementsInstanced"
                  | "drawArraysInstanced",
              ) => {
                const origFn: unknown = Reflect.get(ctx, name);
                if (typeof origFn !== "function") return;
                Reflect.set(ctx, name, function (...args: unknown[]) {
                  Reflect.apply(origFn, ctx, args);
                  if (currentFb === null) {
                    visibleDirty = true;
                    scheduleRafCapture();
                  }
                });
              };
              wrapDraw("drawElements");
              wrapDraw("drawArrays");
              wrapDraw("drawElementsInstanced");
              wrapDraw("drawArraysInstanced");
            }
            return ctx;
          },
        });
      }

      window.__visibleCanvasAudit = {
        frames: () => [...frames],
        flush: () => captureNow("flush"),
      };
    });

    // Delay one picture so the viewport can turn while loading is still underway.
    let delayedOnce = false;
    await page.route("**/assets/images/pictures/frame.png", async (route) => {
      if (!delayedOnce) {
        delayedOnce = true;
        await new Promise((r) => setTimeout(r, 200));
      }
      await route.continue();
    });

    await page.setViewportSize(compactPort);
    const gotoPromise = page.goto(url);
    await new Promise((r) => setTimeout(r, 100));
    await page.setViewportSize(compactLand);
    await gotoPromise;
    await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
    await new Promise((r) => setTimeout(r, 100));

    const captured = await page.evaluate(() => {
      window.__visibleCanvasAudit?.flush();
      return window.__visibleCanvasAudit?.frames() ?? [];
    });
    expect(
      captured.length,
      "must capture at least one drawn visible canvas frame before first spin",
    ).toBeGreaterThanOrEqual(1);

    // Every single visible canvas frame drawn before the first spin must be a clean
    // resting frame (exact resting size, fully opaque scene background, no dark-sheet
    // dimming, and no leaked warmup scene or celebration overlay — only the expected
    // disabled->enabled control/readout update when /api/session arrives).
    const finalRest = captured.at(-1)!;
    for (const f of captured) {
      expect(
        `${f.width}x${f.height}`,
        `visible frame #${f.index} (${f.reason}) drew onto the visible canvas before rest at size ${f.width}x${f.height} (expected resting ${finalRest.width}x${finalRest.height})`,
      ).toBe(`${finalRest.width}x${finalRest.height}`);
      let diffPx = 0;
      let transparentPx = 0;
      let darkenedPx = 0;
      const totalPx = f.gridW * f.gridH;
      for (let i = 0; i < f.gridRgba.length; i += 4) {
        const r = f.gridRgba[i]!;
        const g = f.gridRgba[i + 1]!;
        const b = f.gridRgba[i + 2]!;
        const a = f.gridRgba[i + 3]!;
        if (a < 240) transparentPx++;
        const rr = finalRest.gridRgba[i]!;
        const rg = finalRest.gridRgba[i + 1]!;
        const rb = finalRest.gridRgba[i + 2]!;
        const ra = finalRest.gridRgba[i + 3]!;
        if (
          Math.max(
            Math.abs(r - rr),
            Math.abs(g - rg),
            Math.abs(b - rb),
            Math.abs(a - ra),
          ) > 24
        ) {
          diffPx++;
        }
        const lum = (r + g + b) / 3;
        const refLum = (rr + rg + rb) / 3;
        if (refLum - lum > 40) darkenedPx++;
      }
      expect(
        transparentPx,
        `visible frame #${f.index} (${f.reason}, ${f.width}x${f.height}) had ${transparentPx}/${totalPx} transparent grid pixels — warmup drew onto the visible canvas`,
      ).toBe(0);
      expect(
        darkenedPx,
        `visible frame #${f.index} (${f.reason}, ${f.width}x${f.height}) had ${darkenedPx}/${totalPx} darkened grid pixels vs rest — possible dark sheet or dim celebration before a win`,
      ).toBeLessThanOrEqual(80);
      expect(
        diffPx,
        `visible frame #${f.index} (${f.reason}, ${f.width}x${f.height}) differed from clean resting frame by ${diffPx}/${totalPx} grid pixels — something of a win drew onto the visible canvas before rest`,
      ).toBeLessThanOrEqual(120);
    }

    // Unseen big-win warmup must never play a sound.
    expect(await soundsInOrder(page)).toEqual([]);

    // Next, fail a picture request on a fresh load: must show an error and never enable Spin with a hole.
    await page.unroute("**/assets/images/pictures/frame.png");
    await page.route("**/assets/images/pictures/frame.png", (route) =>
      route.fulfill({ status: 500, body: "boom" }),
    );
    await page.goto(url);
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.getByRole("button", { name: "Spin" })).toHaveCount(0);
  });

  test("clips with sheet, coins, outline, and sheen make no textures, uploads, or shaders at any start", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await installWebGLMeter(page);
    await page.setViewportSize({ width: 400, height: 240 });
    await page.goto("/e2e/pages/picture-budget.html?mode=clips");
    await expect
      .poll(() => {
        if (errors.length) throw new Error(errors.join("\n"));
        return page.title();
      })
      .toBe("Ready");

    await resetMeter(page);
    // 1st start of all 5 clip kinds: zero shaders, zero canvases, zero image/canvas uploads
    // (only the pooled intermediate render target sized to the filtered piece for sheen).
    await page.evaluate(() => window.pictureBudgetProof.playAllClips());
    const first = await readMeter(page);
    expect(first.shadersCompiled).toBe(0);
    expect(first.programsLinked).toBe(0);
    expect(first.canvasesCreated).toBe(0);
    expect(first.highSmoothingCalls).toEqual([]);
    expect(first.uploads.filter((u) => u.sourceKind !== "null")).toEqual([]);

    // 2nd start of all 5 clip kinds: zero textures, zero uploads, zero shaders, zero canvases.
    await resetMeter(page);
    await page.evaluate(() => window.pictureBudgetProof.playAllClips());
    const second = await readMeter(page);
    expect(second.texturesCreated).toBe(0);
    expect(second.uploads).toEqual([]);
    expect(second.shadersCompiled).toBe(0);
    expect(second.programsLinked).toBe(0);
    expect(second.canvasesCreated).toBe(0);
    expect(second.highSmoothingCalls).toEqual([]);
  });

  test("ready digits match Pixi Text across all test languages and currencies and upload nothing during count-up", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await installWebGLMeter(page);
    await page.setViewportSize({ width: 400, height: 240 });
    await page.goto("/e2e/pages/picture-budget.html?mode=digits");
    await expect
      .poll(() => {
        if (errors.length) throw new Error(errors.join("\n"));
        return page.title();
      })
      .toBe("Ready");

    const rows = await page.evaluate(() =>
      window.pictureBudgetProof.compareDigits(),
    );
    expect(rows.length).toBe(18);
    for (const row of rows) {
      expect(row.inkCount, `${row.label} has ink`).toBeGreaterThan(100);
      for (let edge = 0; edge < 4; edge++) {
        expect(
          Math.abs(row.refBox[edge]! - row.digBox[edge]!),
          `${row.label} edge ${edge}: ref=${row.refBox.join(",")} dig=${row.digBox.join(",")}`,
        ).toBeLessThanOrEqual(2);
      }
      // Small AA tolerance only (< 12% of ink pixels differing by > 36/255).
      expect(
        row.diffPx / row.inkCount,
        `${row.label} diffPx=${row.diffPx}/${row.inkCount}`,
      ).toBeLessThan(0.12);
    }

    await resetMeter(page);
    await page.evaluate(() => window.pictureBudgetProof.countUpDigits(25));
    const snap = await readMeter(page);
    expect(
      snap.texturesCreated,
      `clips snap: ${JSON.stringify({ tex: snap.texturesCreated, uploads: snap.uploads, shaders: snap.shaderEvents, canvases: snap.canvasesCreated })}`,
    ).toBe(0);
    expect(snap.uploads).toEqual([]);
    expect(snap.canvasesCreated).toBe(0);

    // Fallback & silent WebGL upload error ink parity:
    // - silent WebGL INVALID_VALUE on digit atlas upload must draw ordinary Pixi Text (not 0 ink)
    // - stale WebGL errors before digit upload must be cleared so digits still use the atlas
    // - small MAX_TEXTURE_SIZE, 60 currencies + back to USD, and mid-count swaps must match Pixi Text ink
    // - gl.getError() must never be called during count-up frames in a round
    const fb = await page.evaluate(() =>
      window.pictureBudgetProof.compareDigitsFallbacks(),
    );
    expect(
      fb.staleErrorUsedAtlas,
      "stale WebGL error before digit upload must be cleared so atlas stays active",
    ).toBe(true);
    expect(
      fb.countUpGetErrorCalls,
      "gl.getError() must never be called during count-up frames",
    ).toBe(0);
    for (const row of fb.rows) {
      expect(
        row.digInkCount,
        `${row.label}: drawn ink=${row.digInkCount}, expected ordinary Pixi Text ink~=${row.inkCount}`,
      ).toBeGreaterThan(100);
      for (let edge = 0; edge < 4; edge++) {
        expect(
          Math.abs(row.refBox[edge]! - row.digBox[edge]!),
          `${row.label} edge ${edge}: ref=${row.refBox.join(",")} dig=${row.digBox.join(",")}`,
        ).toBeLessThanOrEqual(2);
      }
      expect(
        row.diffPx / row.inkCount,
        `${row.label} diffPx=${row.diffPx}/${row.inkCount}`,
      ).toBeLessThan(0.12);
    }
  });

  test("plain box rounded corners are anti-aliased at density 1 without graphics card smoothing", async ({
    browser,
  }) => {
    for (const dpr of [1, 1.5, 2, 3]) {
      const ctx = await browser.newContext({
        viewport: { width: 400, height: 240 },
        deviceScaleFactor: dpr,
      });
      try {
        const page = await ctx.newPage();
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await installWebGLMeter(page);
        await page.goto("/e2e/pages/picture-budget.html?mode=digits");
        await expect
          .poll(() => {
            if (errors.length) throw new Error(errors.join("\n"));
            return page.title();
          })
          .toBe("Ready");

        if (dpr === 1) {
          const check = await page.evaluate(() =>
            window.pictureBudgetProof.checkPlainBoxCorners(),
          );
          expect(check.fullCount, "plain box stroke is drawn").toBeGreaterThan(
            20,
          );
          expect(
            check.partialCount,
            `plain box corner must have anti-aliased edge pixels, got full=${check.fullCount}, partial=${check.partialCount}`,
          ).toBeGreaterThanOrEqual(12);
        }

        const merged = await page.evaluate(() =>
          window.pictureBudgetProof.checkMergedOpenings(),
        );
        for (const r of merged) {
          expect(
            r.tooDarkCount,
            `${r.name} @dpr=${r.dpr}: ${r.tooDarkCount} pixels darker than sheet=${r.sheetRed} (minRed=${r.minRed})`,
          ).toBe(0);
          expect(
            r.tooBrightCount,
            `${r.name} @dpr=${r.dpr}: ${r.tooBrightCount} pixels brighter than opening=${r.openingRed} (maxRed=${r.maxRed})`,
          ).toBe(0);
          expect(
            r.brightGapCount,
            `${r.name} @dpr=${r.dpr}: ${r.brightGapCount} bright gap pixels between sheet and fringe`,
          ).toBe(0);
          expect(
            r.partialCount,
            `${r.name} @dpr=${r.dpr}: expected anti-aliased opening fringe pixels`,
          ).toBeGreaterThanOrEqual(4);
        }
      } finally {
        await ctx.close();
      }
    }
  });

  test("detects high imageSmoothingQuality outside stored pictures and loads cleanly with reduced motion and without WebGL extras", async ({
    page,
  }) => {
    await installWebGLMeter(page);
    // Hide optional WebGL extensions while keeping required core context intact.
    await page.addInitScript(() => {
      const wrap = (proto: WebGLRenderingContext | WebGL2RenderingContext) => {
        const orig: unknown = Object.getOwnPropertyDescriptor(
          proto,
          "getExtension",
        )?.value;
        if (typeof orig !== "function") return;
        Object.defineProperty(proto, "getExtension", {
          configurable: true,
          writable: true,
          value(this: WebGLRenderingContext, name: string): unknown {
            if (
              name === "EXT_texture_filter_anisotropic" ||
              name === "WEBKIT_EXT_texture_filter_anisotropic" ||
              name === "WEBGL_debug_renderer_info"
            ) {
              return null;
            }
            const ext: unknown = Reflect.apply(orig, this, [name]);
            return ext;
          },
        });
      };
      wrap(WebGLRenderingContext.prototype);
      if (typeof WebGL2RenderingContext !== "undefined") {
        wrap(WebGL2RenderingContext.prototype);
      }
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await startGameServer(plFolder, "win");
    const url = await clientUrl(plFolder, "pl");
    await page.clock.install();
    await page.setViewportSize(compactLand);
    await page.goto(url);
    await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
    await holdTime(page);
    await resetMeter(page);
    await playFastRound(page);

    const clean = await readMeter(page);
    expect(clean.highSmoothingCalls).toEqual([]);

    // Inject the high-smoothing fault and prove the meter catches it immediately.
    await page.evaluate(() => {
      const c = document.createElement("canvas");
      const ctx = c.getContext("2d")!;
      ctx.imageSmoothingQuality = "high";
    });
    const afterFault = await readMeter(page);
    expect(afterFault.highSmoothingCalls).toHaveLength(1);
  });

  test("opens when shader preload fails or an animation preload never answers, and still reports required failures", async ({
    browser,
  }) => {
    await startGameServer(plFolder, "win,win");
    const url = await clientUrl(plFolder, "pl");

    // 1. Failing shader preload: throw once on the first framebuffer creation during warmup.
    const ctxFail = await browser.newContext({ viewport: compactLand });
    const pageFail = await ctxFail.newPage();
    try {
      const warnings: string[] = [];
      pageFail.on("console", (msg) => {
        if (msg.type() === "warning") warnings.push(msg.text());
      });
      await pageFail.addInitScript(() => {
        let tripped = false;
        const wrap = (
          proto: WebGLRenderingContext | WebGL2RenderingContext,
        ) => {
          const orig: unknown = Object.getOwnPropertyDescriptor(
            proto,
            "createFramebuffer",
          )?.value;
          if (typeof orig !== "function") return;
          Object.defineProperty(proto, "createFramebuffer", {
            configurable: true,
            writable: true,
            value(this: WebGLRenderingContext): unknown {
              if (!tripped) {
                tripped = true;
                throw new Error("injected preload framebuffer failure");
              }
              return Reflect.apply(orig, this, []);
            },
          });
        };
        wrap(WebGLRenderingContext.prototype);
        if (typeof WebGL2RenderingContext !== "undefined") {
          wrap(WebGL2RenderingContext.prototype);
        }
      });
      await pageFail.goto(url);
      const raiseFail = pageFail.getByRole("button", {
        name: "Raise the bet",
        exact: true,
      });
      await expect(raiseFail).toBeEnabled();
      expect(warnings.some((w) => w.includes("Shader preload"))).toBe(true);
      await startRound(pageFail);
      await pageFail.keyboard.press("Space");
      await expect(raiseFail).toBeEnabled({ timeout: 15_000 });
    } finally {
      await ctxFail.close();
    }

    // 2. Hanging optional preload: never answer the lazy motion module import.
    const ctxHang = await browser.newContext({ viewport: compactLand });
    const pageHang = await ctxHang.newPage();
    let releaseHang: (() => void) | undefined;
    try {
      const warnings: string[] = [];
      pageHang.on("console", (msg) => {
        if (msg.type() === "warning") warnings.push(msg.text());
      });
      await pageHang.route(/stage\/motion\.ts/, async (route) => {
        await new Promise<void>((resolve) => {
          releaseHang = resolve;
        });
        await route.abort().catch(() => {});
      });
      await pageHang.goto(url);
      const raiseHang = pageHang.getByRole("button", {
        name: "Raise the bet",
        exact: true,
      });
      await expect(raiseHang).toBeEnabled({ timeout: 15_000 });
      expect(warnings.some((w) => w.includes("timed out"))).toBe(true);
      await startRound(pageHang);
      await pageHang.keyboard.press("Space");
      await expect(raiseHang).toBeEnabled({ timeout: 15_000 });
    } finally {
      releaseHang?.();
      await ctxHang.close();
    }

    // 3. Required image failure is still reported as a fatal startup error.
    const ctxRealFail = await browser.newContext({ viewport: compactLand });
    const pageRealFail = await ctxRealFail.newPage();
    try {
      await pageRealFail.route("**/images/table.png", (route) =>
        route.fulfill({ status: 500, body: "broken" }),
      );
      await pageRealFail.goto(url);
      await expect(pageRealFail.getByRole("alert")).toContainText(
        "The game cannot start.",
      );
    } finally {
      await ctxRealFail.close();
    }
  });
});
