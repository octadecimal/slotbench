import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import sharp from "sharp";
import { createServer as vite, type ViteDevServer } from "vite";
import type { openGame } from "../src/open-game.ts";
import { copyGame, shortStops } from "./game-folder.ts";
import { createServer, freePort } from "./server.ts";
import { drawLess, holdTime, startRound } from "./time.ts";

declare global {
  interface Window {
    __pageTestGame?: Awaited<ReturnType<typeof openGame>>;
    __fadeSamples?: number[];
    __xss?: unknown;
    __loseStartupContext?: () => void;
    __restoreStartupContext?: () => void;
    __borderToBlobCount?: () => number;
    __resetBorderToBlobCount?: () => void;
    __delayNextToBlobMs?: number;
    __delayedToBlobSettled?: boolean;
    __holdNextToBlob?: boolean;
    __isToBlobHeld?: () => boolean;
    __releaseHeldToBlob?: () => void;
    __inFlightToBlobs?: () => number;
  }
}

const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);
const sampleSixPageJson = fileURLToPath(
  new URL(
    "../../../../libs/mechanaria/games/sample-six/page.json",
    import.meta.url,
  ),
);

let workerTemp: string;
let serverPort: string;
let server: ReturnType<typeof createServer> | undefined;
let sampleWithPage: string;
let sampleSymbolsPage: string;
let sampleDimmedPage: string;
let pocketWithoutPage: string;
const devServers = new Map<string, ViteDevServer>();

async function startClient(folder: string, key: string) {
  let dev = devServers.get(key);
  if (dev) return dev.resolvedUrls!.local[0]!;
  const prevGame = process.env.MECHANARIA_GAME;
  const prevPort = process.env.MECHANARIA_SERVER_PORT;
  process.env.MECHANARIA_GAME = folder;
  process.env.MECHANARIA_SERVER_PORT = serverPort;
  try {
    dev = await vite({
      configFile,
      clearScreen: false,
      logLevel: "silent",
      cacheDir: join(workerTemp, `vite-${key}`),
      server: { port: 0, watch: null, hmr: false },
    });
    await dev.listen(0);
    devServers.set(key, dev);
    return dev.resolvedUrls!.local[0]!;
  } finally {
    if (prevGame === undefined) delete process.env.MECHANARIA_GAME;
    else process.env.MECHANARIA_GAME = prevGame;
    if (prevPort === undefined) delete process.env.MECHANARIA_SERVER_PORT;
    else process.env.MECHANARIA_SERVER_PORT = prevPort;
  }
}

async function startBackend(game: string, rounds?: string) {
  if (server) await server.end();
  server = createServer(serverPort);
  await server.start({ game, ...(rounds !== undefined && { rounds }) });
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

async function exposeGame(page: Page) {
  await page.addScriptTag({
    type: "module",
    content:
      'import { game } from "/src/index.ts"; window.__pageTestGame = game;',
  });
  await page.waitForFunction(() => window.__pageTestGame !== undefined);
}

test.describe("page around a game", () => {
  test.describe.configure({ mode: "default" });

  test.beforeAll(async ({ browserName }, info) => {
    void browserName;
    workerTemp = await mkdtemp(
      join(tmpdir(), `mechanaria-page-w${info.workerIndex}-`),
    );
    serverPort = String(await freePort());
    sampleWithPage = await copyGame(workerTemp, "sample-six");
    await shortStops(sampleWithPage);
    await copyFile(sampleSixPageJson, join(sampleWithPage, "page.json"));
    // One copy with the dark sheet behind its winners, one that dims as Sample Six does.
    const symbolsPage = async (settings: Record<string, unknown>) => {
      const folder = await copyGame(
        await mkdtemp(join(workerTemp, "symbols-")),
        "sample-six",
      );
      await shortStops(folder);
      await copyFile(sampleSixPageJson, join(folder, "page.json"));
      const path = join(folder, "game.json");
      const doc = JSON.parse(await readFile(path, "utf8")) as {
        frontend: {
          children: {
            winPresentation: { settings: Record<string, unknown> };
          };
        };
      };
      Object.assign(doc.frontend.children.winPresentation.settings, {
        "highlight.style": "symbols",
        "highlight.strength": 1,
        ...settings,
      });
      await writeFile(path, JSON.stringify(doc, null, 2));
      return folder;
    };
    sampleSymbolsPage = await symbolsPage({ "highlight.dim": 0 });
    sampleDimmedPage = await symbolsPage({});
    pocketWithoutPage = await copyGame(workerTemp, "pocket-lines");
    await shortStops(pocketWithoutPage);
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

  test("loading screen follows real progress, waits for late images, eases out smoothly, and uses no backdrop-filter", async ({
    page,
  }) => {
    await startBackend(sampleWithPage, "loss");
    const url = await startClient(sampleWithPage, "s6-page");
    await page.setViewportSize({ width: 480, height: 270 });

    // Delay one required image so we can observe the loading screen mid-load.
    let releaseImage!: () => void;
    const imageReleased = new Promise<void>((resolve) => {
      releaseImage = resolve;
    });
    let markRequested!: () => void;
    const imageRequested = new Promise<void>((resolve) => {
      markRequested = resolve;
    });
    await page.route(
      "**/images/pictures/landscape-background.png",
      async (route) => {
        markRequested();
        await imageReleased;
        await route.continue();
      },
    );

    await page.goto(url);
    await expect(page.locator(".sl")).toBeVisible();
    await expect(page.locator('.sl [role="progressbar"]')).toBeVisible();
    await expect(page.locator(".sl-by")).toBeVisible();
    await expect(page.locator(".sl-c")).toHaveAttribute(
      "href",
      "https://slotbench.com/",
    );
    await imageRequested;
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    // Loader must stay visible while a required image is still in flight, and use no backdrop-filter.
    await expect(page.locator(".sl")).toBeVisible();
    await assertNoBackdropFilterOverCanvas(page, "loading");
    const midValue = Number(
      await page
        .locator('.sl [role="progressbar"]')
        .getAttribute("aria-valuenow"),
    );
    expect(midValue).toBeGreaterThan(0);
    expect(midValue).toBeLessThan(100);

    // Record opacity samples while the loader fades out smoothly.
    await page.evaluate(() => {
      const samples: number[] = [];
      window.__fadeSamples = samples;
      const sample = () => {
        const el = document.querySelector<HTMLElement>(".sl");
        if (!el) return;
        const op = Number.parseFloat(getComputedStyle(el).opacity);
        if (op < 0.99 && op > 0.01) samples.push(op);
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });

    releaseImage();
    await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
      timeout: 30_000,
    });
    await expect(page.locator(".sl")).toHaveCount(0);
    await expect(page.locator("#ds-info-btn")).toBeVisible();
    await expect(page.locator(".sb-credit")).toBeVisible();

    const fadeSamples = await page.evaluate(() => window.__fadeSamples ?? []);
    expect(
      fadeSamples.length,
      "loading screen must fade smoothly through intermediate opacities",
    ).toBeGreaterThanOrEqual(2);
  });

  test("keeps Spin disabled until loading ends and starts a spin on Space under 6x CPU throttle", async ({
    page,
  }) => {
    await startBackend(sampleWithPage, "loss");
    const url = await startClient(sampleWithPage, "s6-page");
    await page.setViewportSize({ width: 480, height: 270 });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    let spinRequests = 0;
    page.on("request", (req) => {
      if (new URL(req.url()).pathname === "/api/spin") spinRequests += 1;
    });
    try {
      await page.goto(url);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
        timeout: 15_000,
      });
      await expect(page.locator(".sl")).toHaveCount(0);
      await page.keyboard.press("Space");
      await expect.poll(() => spinRequests).toBe(1);
    } finally {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      await cdp.detach();
    }
  });

  test("loading screen shows a single retry prompt on missing image and recovers on Try again", async ({
    page,
  }) => {
    await startBackend(sampleWithPage, "loss");
    const url = await startClient(sampleWithPage, "s6-page");
    await page.setViewportSize({ width: 480, height: 270 });

    let failOnce = true;
    await page.route(
      "**/images/pictures/landscape-background.png",
      async (route) => {
        if (failOnce) {
          failOnce = false;
          await route.fulfill({ status: 404, body: "missing" });
          return;
        }
        await route.continue();
      },
    );
    await page.goto(url);
    await expect(page.locator(".sl.sl-failed")).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(1);
    await expect(page.locator(".sl-oops p")).toHaveText(
      "The game didn't load.",
    );
    const oopsPlacement = await page.evaluate(() => {
      const word = document.querySelector(".sl-word")!.getBoundingClientRect();
      const oops = document.querySelector(".sl-oops")!.getBoundingClientRect();
      const foot = document.querySelector(".sl-foot")!.getBoundingClientRect();
      return {
        wordBottom: word.bottom,
        oopsTop: oops.top,
        oopsBottom: oops.bottom,
        footTop: foot.top,
      };
    });
    expect(oopsPlacement.oopsTop).toBeGreaterThanOrEqual(
      oopsPlacement.wordBottom - 1,
    );
    expect(oopsPlacement.oopsBottom).toBeLessThanOrEqual(
      oopsPlacement.footTop + 1,
    );
    const retry = page.locator(".sl-oops button");
    await expect(retry).toHaveText("Try again");
    await retry.click();
    await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
      timeout: 30_000,
    });
    await expect(page.locator(".sl")).toHaveCount(0);
  });

  test("corner controls have plain dark grounds, stay clear of game elements across all 5 sizes and notch safe areas, and use no backdrop-filter in any state", async ({
    page,
  }) => {
    const watcher = watchErrors(page);
    try {
      await startBackend(sampleWithPage, "loss");
      const url = await startClient(sampleWithPage, "s6-page");
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto(url);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
        timeout: 30_000,
      });
      await expect(page.locator(".sl")).toHaveCount(0);
      await exposeGame(page);

      // Only one <canvas> in the DOM (borders use pre-baked <img> layers).
      expect(await page.locator("canvas").count()).toBe(1);
      // Recorded-round buttons exist ONLY on standalone pages, never on a server page.
      await expect(page.locator("#ds-rounds")).toHaveCount(0);

      // No element or pseudo-element over the canvas may use backdrop-filter in any state.
      await assertNoBackdropFilterOverCanvas(page, "playing");
      await page.locator("#ds-info-btn").click();
      await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
      await assertNoBackdropFilterOverCanvas(page, "window open");
      await page.keyboard.press("Escape");
      await expect(page.locator("#ds-info-pop")).toBeHidden();

      for (const sel of ["#ds-info-btn", "#ds-fs"] as const) {
        const box = await page.locator(sel).boundingBox();
        expect(box).not.toBeNull();
        await page.mouse.move(
          box!.x + box!.width / 2,
          box!.y + box!.height / 2,
        );
        await page.mouse.down();
        await assertNoBackdropFilterOverCanvas(page, `pressed ${sel}`);
        await page.mouse.up();
        if (sel === "#ds-info-btn") {
          await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
          await assertNoBackdropFilterOverCanvas(page, `clicked ${sel}`);
          await page.keyboard.press("Escape");
          await expect(page.locator("#ds-info-pop")).toBeHidden();
        } else {
          await expect(page.locator("#ds-fs")).toHaveAttribute(
            "aria-pressed",
            "true",
          );
          await assertNoBackdropFilterOverCanvas(page, `clicked ${sel}`);
          await page.locator("#ds-fs").click();
          await expect(page.locator("#ds-fs")).toHaveAttribute(
            "aria-pressed",
            "false",
          );
        }
      }

      // Check all 5 Verify viewports plus realistic phone notch safe-area insets.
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

        await expect
          .poll(
            () =>
              page.evaluate((insets) => {
                const vw = window.innerWidth;
                const vh = window.innerHeight;
                const canvasRect = document
                  .querySelector("canvas")!
                  .getBoundingClientRect();
                const bgRect = document
                  .querySelector("#ds-bg")!
                  .getBoundingClientRect();
                const cornerSelectors = [
                  "#ds-fs",
                  "#ds-info-btn",
                  ".sb-credit",
                ];
                const gameIds = [
                  "game-logo",
                  "reel-cells",
                  "spin-button",
                  "bet-minus",
                  "bet-plus",
                  "balance-readout",
                  "bet-readout",
                  "win-readout",
                ];
                const gameBoxes = gameIds
                  .map((id) => {
                    const corners = window.__pageTestGame?.corners({
                      scene: "pocket-table",
                      element: id,
                    });
                    if (!corners) return undefined;
                    const xs = corners.map((p) => p.x);
                    const ys = corners.map((p) => p.y);
                    return {
                      id,
                      left: Math.min(...xs),
                      top: Math.min(...ys),
                      right: Math.max(...xs),
                      bottom: Math.max(...ys),
                    };
                  })
                  .filter((b): b is NonNullable<typeof b> => b !== undefined);

                const overlaps: string[] = [];
                const outOfSafe: string[] = [];
                for (const sel of cornerSelectors) {
                  const el = document.querySelector<HTMLElement>(sel);
                  if (!el) continue;
                  const r = el.getBoundingClientRect();
                  if (r.top < insets.top - 1)
                    outOfSafe.push(`${sel} top ${r.top} < ${insets.top}`);
                  if (r.left < insets.left - 1)
                    outOfSafe.push(`${sel} left ${r.left} < ${insets.left}`);
                  if (r.right > vw - insets.right + 1)
                    outOfSafe.push(
                      `${sel} right ${r.right} > ${vw - insets.right}`,
                    );
                  if (r.bottom > vh - insets.bottom + 1)
                    outOfSafe.push(
                      `${sel} bottom ${r.bottom} > ${vh - insets.bottom}`,
                    );
                  for (const g of gameBoxes) {
                    const hit =
                      r.left < g.right &&
                      r.right > g.left &&
                      r.top < g.bottom &&
                      r.bottom > g.top;
                    if (hit) overlaps.push(`${sel} overlaps ${g.id}`);
                  }
                }
                return {
                  canvasFullBleed:
                    canvasRect.left === 0 &&
                    canvasRect.top === 0 &&
                    Math.abs(canvasRect.width - vw) <= 1 &&
                    Math.abs(canvasRect.height - vh) <= 1,
                  bgFullBleed:
                    bgRect.left === 0 &&
                    bgRect.top === 0 &&
                    Math.abs(bgRect.width - vw) <= 1 &&
                    Math.abs(bgRect.height - vh) <= 1,
                  overlaps,
                  outOfSafe,
                };
              }, vp.insets),
            {
              message: `${vp.width}x${vp.height} full bleed, safe area, no overlap`,
            },
          )
          .toEqual({
            canvasFullBleed: true,
            bgFullBleed: true,
            overlaps: [],
            outOfSafe: [],
          });
      }

      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
    }
  });

  test("corner controls never overlap logo, reels, buttons, readouts, or each other across sizes and 0/24/47/59 px insets", async ({
    page,
  }) => {
    const watcher = watchErrors(page);
    try {
      await startBackend(sampleWithPage, "loss");
      const url = await startClient(sampleWithPage, "s6-page");
      await page.setViewportSize({ width: 480, height: 270 });
      await page.goto(url);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
        timeout: 30_000,
      });
      await expect(page.locator(".sl")).toHaveCount(0);
      await exposeGame(page);

      const sizes = [
        [360, 640],
        [390, 844],
        [892, 412],
        [1280, 720],
        [1920, 1080],
        [480, 270],
        [270, 480],
        [320, 568],
        [568, 320],
        [768, 1024],
        [1024, 768],
      ] as const;

      type Insets = {
        top: number;
        right: number;
        bottom: number;
        left: number;
      };
      const insetCases = (w: number, h: number): readonly Insets[] => {
        const list: Insets[] = [{ top: 0, right: 0, bottom: 0, left: 0 }];
        for (const px of [24, 47, 59]) {
          list.push(
            { top: px, right: 0, bottom: 0, left: 0 },
            { top: 0, right: px, bottom: 0, left: 0 },
            { top: 0, right: 0, bottom: px, left: 0 },
            { top: 0, right: 0, bottom: 0, left: px },
          );
        }
        if (w > h) {
          list.push({ top: 0, right: 59, bottom: 21, left: 59 });
        } else {
          list.push({ top: 59, right: 0, bottom: 34, left: 0 });
        }
        return list;
      };

      for (const [w, h] of sizes) {
        await page.setViewportSize({ width: w, height: h });
        await page.waitForFunction(
          ([vw, vh]) => window.innerWidth === vw && window.innerHeight === vh,
          [w, h] as const,
        );
        for (const insets of insetCases(w, h)) {
          await page.evaluate((ins) => {
            const root = document.documentElement.style;
            root.setProperty("--ds-safe-top", `${ins.top}px`);
            root.setProperty("--ds-safe-right", `${ins.right}px`);
            root.setProperty("--ds-safe-bottom", `${ins.bottom}px`);
            root.setProperty("--ds-safe-left", `${ins.left}px`);
          }, insets);

          await expect
            .poll(
              () =>
                page.evaluate((ins) => {
                  const vw = window.innerWidth;
                  const vh = window.innerHeight;
                  const gameIds = [
                    "game-logo",
                    "reel-cells",
                    "spin-button",
                    "bet-minus",
                    "bet-plus",
                    "balance-readout",
                    "bet-readout",
                    "win-readout",
                  ];
                  const gameBoxes = gameIds
                    .map((id) => {
                      const corners = window.__pageTestGame?.corners({
                        scene: "pocket-table",
                        element: id,
                      });
                      if (!corners) return undefined;
                      const xs = corners.map((p) => p.x);
                      const ys = corners.map((p) => p.y);
                      return {
                        id,
                        left: Math.min(...xs),
                        top: Math.min(...ys),
                        right: Math.max(...xs),
                        bottom: Math.max(...ys),
                      };
                    })
                    .filter((b): b is NonNullable<typeof b> => b !== undefined);

                  const cornerSelectors = [
                    "#ds-fs",
                    "#ds-info-btn",
                    ".sb-credit",
                  ];
                  const onScreen: {
                    id: string;
                    left: number;
                    top: number;
                    right: number;
                    bottom: number;
                  }[] = [];
                  const outOfSafe: string[] = [];
                  for (const sel of cornerSelectors) {
                    const el = document.querySelector<HTMLElement>(sel);
                    if (!el || el.closest("#ds-info-pop")) continue;
                    const r = el.getBoundingClientRect();
                    if (r.top < ins.top - 1)
                      outOfSafe.push(
                        `${sel} top ${r.top.toFixed(1)} < ${ins.top}`,
                      );
                    if (r.left < ins.left - 1)
                      outOfSafe.push(
                        `${sel} left ${r.left.toFixed(1)} < ${ins.left}`,
                      );
                    if (r.right > vw - ins.right + 1)
                      outOfSafe.push(
                        `${sel} right ${r.right.toFixed(1)} > ${vw - ins.right}`,
                      );
                    if (r.bottom > vh - ins.bottom + 1)
                      outOfSafe.push(
                        `${sel} bottom ${r.bottom.toFixed(1)} > ${vh - ins.bottom}`,
                      );
                    onScreen.push({
                      id: sel,
                      left: r.left,
                      top: r.top,
                      right: r.right,
                      bottom: r.bottom,
                    });
                  }

                  const overlaps: string[] = [];
                  for (let i = 0; i < onScreen.length; i += 1) {
                    const a = onScreen[i]!;
                    for (const g of gameBoxes) {
                      if (
                        a.left < g.right &&
                        a.right > g.left &&
                        a.top < g.bottom &&
                        a.bottom > g.top
                      ) {
                        overlaps.push(`${a.id} overlaps ${g.id}`);
                      }
                    }
                    for (let j = i + 1; j < onScreen.length; j += 1) {
                      const b = onScreen[j]!;
                      if (
                        a.left < b.right &&
                        a.right > b.left &&
                        a.top < b.bottom &&
                        a.bottom > b.top
                      ) {
                        overlaps.push(`${a.id} overlaps ${b.id}`);
                      }
                    }
                  }
                  return { outOfSafe, overlaps };
                }, insets),
              {
                message: `${w}x${h} insets=${JSON.stringify(insets)}`,
              },
            )
            .toEqual({ outOfSafe: [], overlaps: [] });
        }
      }

      // Verify any stowed credit/fullscreen remains reachable inside the open info window.
      await page.setViewportSize({ width: 270, height: 480 });
      await page.evaluate(() => {
        const root = document.documentElement.style;
        root.setProperty("--ds-safe-top", "59px");
        root.setProperty("--ds-safe-right", "0px");
        root.setProperty("--ds-safe-bottom", "34px");
        root.setProperty("--ds-safe-left", "0px");
      });
      await page.locator("#ds-info-btn").click();
      await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
      await expect(page.locator(".sb-credit")).toBeVisible();
      await expect(page.locator("#ds-fs")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.locator("#ds-info-pop")).toBeHidden();

      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
    }
  });

  test("corner controls respond to keyboard, toggle fullscreen across turns, and swap pre-baked borders on second look", async ({
    page,
  }) => {
    const watcher = watchErrors(page);
    try {
      await startBackend(sampleWithPage, "feature,loss");
      const url = await startClient(sampleWithPage, "s6-page");
      await page.setViewportSize({ width: 892, height: 412 });
      await page.goto(url);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
        timeout: 30_000,
      });
      await expect(page.locator(".sl")).toHaveCount(0);
      await exposeGame(page);

      // Keyboard navigation: Space on page controls activates the control (never spins).
      const infoBtn = page.locator("#ds-info-btn");
      await infoBtn.focus();
      await page.keyboard.press("Space");
      await expect(
        page.locator("#ds-info-pop.ds-open"),
        "Space on focused #ds-info-btn must open the info window",
      ).toBeVisible();
      const closeBtn = page.locator(".ds-info-close");
      await expect(closeBtn).toBeFocused();
      expect(
        await page.evaluate(() =>
          window.__pageTestGame?.model.read("lifecycle"),
        ),
        "Space on #ds-info-btn must not start a spin",
      ).toBe("idle");

      await page.keyboard.press("Space");
      await expect(
        page.locator("#ds-info-pop"),
        "Space on focused .ds-info-close must close the info window",
      ).toBeHidden();
      await expect(infoBtn).toBeFocused();
      expect(
        await page.evaluate(() =>
          window.__pageTestGame?.model.read("lifecycle"),
        ),
        "Space on .ds-info-close must not start a spin",
      ).toBe("idle");

      // Enter & Escape focus return still work without accidentally spinning.
      await infoBtn.focus();
      await page.keyboard.press("Enter");
      await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
      await expect(closeBtn).toBeFocused();
      expect(
        await page.evaluate(() =>
          window.__pageTestGame?.model.read("lifecycle"),
        ),
      ).toBe("idle");

      await page.keyboard.press("Escape");
      await expect(page.locator("#ds-info-pop")).toBeHidden();
      await expect(infoBtn).toBeFocused();

      // Credit has fixed Slotbench text and URL.
      const credit = page.locator(".sb-credit");
      await expect(credit).toHaveAttribute("href", "https://slotbench.com/");
      await expect(credit).toContainText(
        "Built with Slotbench · © 2027 Dylan Heyes",
      );

      // Full screen on and off via Space and click, with a turn in each state.
      const fsBtn = page.locator("#ds-fs");
      await expect(fsBtn).toHaveAttribute("aria-pressed", "false");
      await expect(fsBtn).toHaveAttribute("aria-label", "Enter full screen");
      await fsBtn.focus();
      await page.keyboard.press("Space");
      await expect(
        fsBtn,
        "Space on focused #ds-fs must toggle fullscreen",
      ).toHaveAttribute("aria-pressed", "true");
      await expect(fsBtn).toHaveAttribute("aria-label", "Exit full screen");
      expect(
        await page.evaluate(() =>
          window.__pageTestGame?.model.read("lifecycle"),
        ),
        "Space on #ds-fs must not start a spin",
      ).toBe("idle");
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await page.waitForFunction(
          () => window.innerWidth === 390 && window.innerHeight === 844,
        );
        await expect(fsBtn).toHaveAttribute("aria-pressed", "true");
        await expect(page.locator("#ds-bg")).toBeVisible();
        await fsBtn.focus();
        await page.keyboard.press("Space");
        await expect(fsBtn).toHaveAttribute("aria-pressed", "false");
        await expect(fsBtn).toHaveAttribute("aria-label", "Enter full screen");
      } finally {
        await cdp.send("Emulation.clearDeviceMetricsOverride");
        await cdp.detach();
      }
      await page.setViewportSize({ width: 892, height: 412 });
      await page.waitForFunction(
        () => window.innerWidth === 892 && window.innerHeight === 412,
      );
      await expect(fsBtn).toHaveAttribute("aria-pressed", "false");

      // Focused Spin button starts exactly ONE spin on Space (no double spin), and
      // second look changes the active pre-baked border layer.
      await expect(
        page.locator('#ds-bg .ds-bg-layer[data-look="normal"].ds-bg-active'),
      ).toHaveCount(1);
      let spinRequests = 0;
      const countSpin = (req: { url: () => string }) => {
        if (new URL(req.url()).pathname === "/api/spin") spinRequests += 1;
      };
      page.on("request", countSpin);
      try {
        const spinBtn = page.getByRole("button", { name: "Spin" });
        await spinBtn.focus();
        await expect(spinBtn).toBeFocused();
        await page.keyboard.press("Space");
        await expect(
          page.locator('#ds-bg .ds-bg-layer[data-look="second"].ds-bg-active'),
        ).toHaveCount(1, { timeout: 10_000 });
        expect(
          spinRequests,
          "Space on focused Spin button must send exactly one spin request",
        ).toBe(1);
      } finally {
        page.off("request", countSpin);
      }
      await page.keyboard.press("Space");
      await expect(
        page.locator('#ds-bg .ds-bg-layer[data-look="normal"].ds-bg-active'),
      ).toHaveCount(1, { timeout: 15_000 });

      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
    }
  });

  test.describe("the keys go back to the game after a clicked page button", () => {
    test.use({ hasTouch: true });

    /** Opens the page and counts the spins that it asks for. */
    async function openForKeys(page: Page) {
      // One for each spin of a test, and some to spare.
      await startBackend(sampleWithPage, Array(12).fill("loss").join(","));
      const url = await startClient(sampleWithPage, "s6-page");
      await page.setViewportSize({ width: 640, height: 360 });
      let spins = 0;
      page.on("request", (req) => {
        if (new URL(req.url()).pathname === "/api/spin") spins += 1;
      });
      await page.goto(url);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
        timeout: 30_000,
      });
      await expect(page.locator(".sl")).toHaveCount(0);
      await exposeGame(page);
      const resting = () =>
        page.waitForFunction(
          () => window.__pageTestGame?.model.read("lifecycle") === "idle",
        );
      let expected = 0;
      return {
        async spaceSpins(after: string) {
          await page.keyboard.press("Space");
          expected += 1;
          await expect.poll(() => spins, `Space spins ${after}`).toBe(expected);
          await resting();
        },
        async noSpin(after: string) {
          expect(
            await page.evaluate(() =>
              window.__pageTestGame?.model.read("lifecycle"),
            ),
            `no spin ${after}`,
          ).toBe("idle");
          expect(spins, `no spin ${after}`).toBe(expected);
        },
      };
    }

    test("full screen gives Space back after a click and after a tap", async ({
      page,
    }) => {
      const watcher = watchErrors(page);
      try {
        const keys = await openForKeys(page);
        const fs = page.locator("#ds-fs");
        const full = (on: boolean) =>
          expect(fs).toHaveAttribute("aria-pressed", String(on));

        await fs.click();
        await full(true);
        await keys.spaceSpins("after a click into full screen");
        await full(true);
        await fs.click();
        await full(false);
        await keys.spaceSpins("after a click out of full screen");
        await full(false);

        await fs.tap();
        await full(true);
        await keys.spaceSpins("after a tap");
        await full(true);
        // Leaving without the button, as Escape does, which a test cannot press.
        await page.evaluate(() => document.exitFullscreen());
        await full(false);
        await keys.spaceSpins("after full screen was left");

        expect(watcher.problems).toEqual([]);
      } finally {
        watcher.stop();
      }
    });

    test("full screen keeps Space after a key, and gives it back when refused", async ({
      page,
    }) => {
      const watcher = watchErrors(page);
      try {
        const keys = await openForKeys(page);
        const fs = page.locator("#ds-fs");
        const full = (on: boolean) =>
          expect(fs).toHaveAttribute("aria-pressed", String(on));

        await fs.focus();
        await page.keyboard.press("Space");
        await full(true);
        await expect(fs).toBeFocused();
        await keys.noSpin("after a key pressed the button");
        await page.keyboard.press("Space");
        await full(false);
        await expect(fs).toBeFocused();

        // A click that no pointer made, as a screen reader's can be.
        await fs.evaluate((button: HTMLButtonElement) => button.click());
        await full(true);
        await expect(fs).toBeFocused();
        await page.keyboard.press("Space");
        await full(false);
        await keys.noSpin("after a click without a pointer");

        await page.evaluate(() => {
          document.documentElement.requestFullscreen = () =>
            Promise.reject(new Error("refused"));
        });
        await fs.click();
        await keys.spaceSpins("after full screen was refused");
        expect(watcher.problems).toEqual([]);
      } finally {
        watcher.stop();
      }
    });

    test("the info window gives Space back once it is closed, and never spins behind it", async ({
      page,
    }) => {
      const watcher = watchErrors(page);
      try {
        const keys = await openForKeys(page);
        const info = page.locator("#ds-info-btn");
        const pop = page.locator("#ds-info-pop");
        const close = page.locator(".ds-info-close");
        const isOpen = () =>
          expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();

        await info.click();
        await isOpen();
        await page.locator("#ds-info-title").click();
        await page.keyboard.press("Space");
        await isOpen();
        await keys.noSpin("behind the open text");
        await close.click();
        await expect(pop).toBeHidden();
        await keys.spaceSpins("after the close button");

        await info.click();
        await isOpen();
        await page.keyboard.press("Escape");
        await expect(pop).toBeHidden();
        await keys.spaceSpins("after Escape");

        await info.tap();
        await isOpen();
        await page.touchscreen.tap(40, 250);
        await expect(pop).toBeHidden();
        await keys.spaceSpins("after a tap beside the text");

        expect(watcher.problems).toEqual([]);
      } finally {
        watcher.stop();
      }
    });

    test("the info window gives Space to one thing at a time, and keeps it without a pointer", async ({
      page,
    }) => {
      const watcher = watchErrors(page);
      try {
        const keys = await openForKeys(page);
        const info = page.locator("#ds-info-btn");
        const pop = page.locator("#ds-info-pop");
        const close = page.locator(".ds-info-close");
        const isOpen = () =>
          expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();

        await info.click();
        await isOpen();
        await info.click();
        await expect(pop).toBeHidden();
        await keys.spaceSpins("after the info button closed it");

        // Space on the focused close button closes, and does only that.
        await info.click();
        await isOpen();
        await page.keyboard.press("Space");
        await expect(pop).toBeHidden();
        await keys.noSpin("with the Space that closed the text");
        await keys.spaceSpins("after that");

        // Full screen in the info window, where a small screen puts it.
        await info.click();
        await isOpen();
        await page.evaluate(() => {
          const button = document.querySelector("#ds-fs")!;
          button.classList.add("ds-in-info");
          document.querySelector("#ds-info-pop")!.append(button);
        });
        await page.locator("#ds-fs").click();
        await expect(page.locator("#ds-fs")).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        await page.keyboard.press("Space");
        await isOpen();
        await keys.noSpin("behind the open text, after full screen");
        // Firefox keeps Escape for itself in full screen.
        await close.click();
        await expect(pop).toBeHidden();
        await keys.spaceSpins("after that text closed");

        // Opened without a pointer: the focus stays with the buttons.
        await info.evaluate((button: HTMLButtonElement) => {
          button.focus();
          button.click();
        });
        await isOpen();
        await close.evaluate((button: HTMLButtonElement) => button.click());
        await expect(info).toBeFocused();
        await page.keyboard.press("Space");
        await isOpen();
        await keys.noSpin("after a click without a pointer");
        expect(watcher.problems).toEqual([]);
      } finally {
        watcher.stop();
      }
    });
    test("a press that is dragged off a button leaves Space to the game", async ({
      page,
    }) => {
      const watcher = watchErrors(page);
      try {
        const keys = await openForKeys(page);
        const fs = page.locator("#ds-fs");
        const dragOff = async (button: Locator) => {
          await button.hover();
          await page.mouse.down();
          await page.mouse.move(40, 250);
          await page.mouse.up();
        };

        await dragOff(fs);
        await keys.spaceSpins("after a press left full screen's button");
        await expect(fs).toHaveAttribute("aria-pressed", "false");
        await dragOff(page.locator("#ds-info-btn"));
        await keys.spaceSpins("after a press left the info button");
        await expect(page.locator("#ds-info-pop")).toBeHidden();

        expect(watcher.problems).toEqual([]);
      } finally {
        watcher.stop();
      }
    });

    test("Tab still reaches the buttons, and a click after it gives the keys back", async ({
      page,
    }) => {
      const watcher = watchErrors(page);
      try {
        const keys = await openForKeys(page);
        const fs = page.locator("#ds-fs");
        const info = page.locator("#ds-info-btn");
        const full = (on: boolean) =>
          expect(fs).toHaveAttribute("aria-pressed", String(on));
        const tabTo = async (button: Locator) => {
          for (let press = 0; press < 10; press += 1) {
            if (await button.evaluate((el) => el === document.activeElement)) {
              break;
            }
            await page.keyboard.press("Tab");
          }
          await expect(button).toBeFocused();
        };

        await tabTo(fs);
        await page.keyboard.press("Enter");
        await full(true);
        await page.keyboard.press("Enter");
        await full(false);
        await fs.click();
        await full(true);
        await keys.spaceSpins("after a click on the focused button");
        await fs.click();
        await full(false);

        await tabTo(info);
        await fs.click();
        await full(true);
        await keys.spaceSpins(
          "after a click on the button beside the focused one",
        );

        expect(watcher.problems).toEqual([]);
      } finally {
        watcher.stop();
      }
    });

    test("a click with a count and no pointer counts as a key", async ({
      page,
    }) => {
      const watcher = watchErrors(page);
      try {
        const keys = await openForKeys(page);
        const fs = page.locator("#ds-fs");
        const info = page.locator("#ds-info-btn");
        const pop = page.locator("#ds-info-pop");
        const full = (on: boolean) =>
          expect(fs).toHaveAttribute("aria-pressed", String(on));
        const press = (button: Locator) =>
          button.evaluate((el) => {
            el.dispatchEvent(
              new PointerEvent("click", {
                bubbles: true,
                cancelable: true,
                detail: 1,
                pointerType: "",
              }),
            );
          });

        await fs.focus();
        await press(fs);
        await full(true);
        await expect(fs).toBeFocused();
        await press(fs);
        await full(false);

        await info.focus();
        await press(info);
        await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
        await press(page.locator(".ds-info-close"));
        await expect(pop).toBeHidden();
        await expect(info).toBeFocused();

        // The info button closes it too, while the focus is inside.
        await page.keyboard.press("Enter");
        await expect(page.locator(".ds-info-close")).toBeFocused();
        await info.evaluate((button: HTMLButtonElement) => button.click());
        await expect(pop).toBeHidden();
        await expect(info).toBeFocused();
        await keys.noSpin("without a pointer");

        expect(watcher.problems).toEqual([]);
      } finally {
        watcher.stop();
      }
    });
  });

  test("omits fullscreen button when browser has no fullscreen API and renders info text strictly as plain text", async ({
    page,
  }) => {
    const customDir = await mkdtemp(join(workerTemp, "custom-page-"));
    const customGame = await copyGame(customDir, "sample-six");
    const rawPage = JSON.parse(
      await readFile(sampleSixPageJson, "utf8"),
    ) as Record<string, unknown>;
    const xssTitle = '<img src=x onerror="window.__xss=1">Sample & Six';
    const xssSummary = "<script>window.__xss=2</script>Plain summary";
    await writeFile(
      join(customGame, "page.json"),
      JSON.stringify({
        ...rawPage,
        loading: false,
        info: {
          title: xssTitle,
          summary: xssSummary,
          points: ["<b>Not bold</b>"],
        },
      }),
    );

    await startBackend(customGame, "loss");
    const url = await startClient(customGame, "custom-xss");
    await page.addInitScript(() => {
      Object.defineProperty(document, "fullscreenEnabled", {
        configurable: true,
        get: () => false,
      });
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(url);
    await expect(page.locator("#ds-info-btn")).toBeVisible();
    await expect(page.locator("#ds-fs")).toHaveCount(0);
    await expect(page.locator(".sl")).toHaveCount(0);
    // Info button shifts into slot 0 when fullscreen button is absent.
    await expect(page.locator("#ds-info-btn")).not.toHaveClass(/ds-slot-1/);

    await page.locator("#ds-info-btn").click();
    await expect(page.locator("#ds-info-title")).toHaveText(xssTitle);
    await expect(page.locator(".ds-info-sum")).toHaveText(xssSummary);
    await expect(page.locator(".ds-info-pts li").first()).toHaveText(
      "<b>Not bold</b>",
    );
    expect(
      await page.evaluate(() => ({
        xss: window.__xss,
        injectedImgs: document.querySelectorAll("#ds-info-pop img").length,
        injectedBold: document.querySelectorAll("#ds-info-pop b").length,
      })),
    ).toEqual({ xss: undefined, injectedImgs: 0, injectedBold: 0 });

    // With page.json loading: false, a missing required image shows exactly one alert (never two).
    await page.route("**/images/pictures/portrait-background.png", (route) =>
      route.fulfill({ status: 404, body: "missing" }),
    );
    await page.goto(url);
    await expect(page.getByRole("alert")).toHaveCount(1);
    await expect(page.getByRole("alert")).toContainText(
      "portrait-background.png",
    );
  });

  test("a game without page.json loads no page parts and keeps zero console or HTTP errors", async ({
    page,
  }) => {
    const watcher = watchErrors(page);
    const requestedUrls: string[] = [];
    page.on("request", (req) => requestedUrls.push(req.url()));
    try {
      await startBackend(pocketWithoutPage, "loss");
      const url = await startClient(pocketWithoutPage, "pl-no-page");
      await page.setViewportSize({ width: 640, height: 360 });
      await page.goto(url);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();

      // A game without page.json must not get viewport-fit=cover.
      const viewportMeta = await page
        .locator('meta[name="viewport"]')
        .getAttribute("content");
      expect(viewportMeta).toBe("width=device-width, initial-scale=1");

      expect(
        await page
          .locator(
            ".sl, #ds-bg, #ds-fs, #ds-info-btn, #ds-info-pop, .sb-credit",
          )
          .count(),
      ).toBe(0);
      expect(
        requestedUrls.filter((u) =>
          /page\.json|page-host|page-loading|page-borders|page-chrome|page-rounds|standalone-/.test(
            u,
          ),
        ),
      ).toEqual([]);
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
    }
  });

  test("loading screen waits for a real stage draw on startup context loss, ends once restored, and fails after timeout if never restored", async ({
    page,
  }) => {
    await startBackend(sampleWithPage, "loss");
    const url = await startClient(sampleWithPage, "s6-page");
    await page.setViewportSize({ width: 480, height: 270 });
    await page.addInitScript(() => {
      let loseExt: WEBGL_lose_context | null = null;
      let lostOnce = false;
      let restoredListeners = 0;
      const getContextDesc = Object.getOwnPropertyDescriptor(
        HTMLCanvasElement.prototype,
        "getContext",
      );
      const origGetContext =
        typeof getContextDesc?.value === "function"
          ? (getContextDesc.value as (
              this: HTMLCanvasElement,
              ...args: unknown[]
            ) => RenderingContext | null)
          : undefined;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        contextId: string,
        ...args: unknown[]
      ) {
        const ctx = origGetContext
          ? origGetContext.apply(this, [contextId, ...args])
          : null;
        if (
          this.isConnected &&
          !loseExt &&
          (ctx instanceof WebGL2RenderingContext ||
            ctx instanceof WebGLRenderingContext)
        ) {
          loseExt = ctx.getExtension("WEBGL_lose_context");
          if (loseExt) {
            const ext = loseExt;
            window.__restoreStartupContext = () => ext.restoreContext();
          }
        }
        return ctx;
      } as typeof HTMLCanvasElement.prototype.getContext;

      const addDesc = Object.getOwnPropertyDescriptor(
        EventTarget.prototype,
        "addEventListener",
      );
      const origAdd =
        typeof addDesc?.value === "function"
          ? (addDesc.value as (
              this: EventTarget,
              type: string,
              listener: EventListenerOrEventListenerObject | null,
              options?: boolean | AddEventListenerOptions,
            ) => void)
          : undefined;
      HTMLCanvasElement.prototype.addEventListener = function (
        this: HTMLCanvasElement,
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
      ) {
        origAdd?.call(this, type, listener, options);
        if (this.isConnected && type === "webglcontextrestored") {
          restoredListeners += 1;
          // Lose the context right after the stage attaches its restore listener, before first draw.
          if (restoredListeners === 2 && !lostOnce && loseExt) {
            lostOnce = true;
            loseExt.loseContext();
          }
        }
      };
    });

    // Case 1: context lost before first draw -> stays on loading screen, then finishes after restore.
    await page.clock.install();
    await page.goto(url);
    await expect(page.locator(".sl")).toBeVisible();
    await expect(page.getByRole("button", { name: "Spin" })).toBeAttached();
    await page.clock.runFor(4000);
    await expect(
      page.locator(".sl"),
      "loading screen must stay visible while graphics are lost before first draw",
    ).toBeVisible();

    await page.evaluate(() => window.__restoreStartupContext?.());
    await page.clock.runFor(4000);
    await expect(page.locator(".sl")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();

    // Case 2: context never restored -> times out cleanly to failed-load prompt and stops systems.
    await page.goto(url);
    await expect(page.locator(".sl")).toBeVisible();
    await expect(page.getByRole("button", { name: "Spin" })).toBeAttached();
    await page.clock.runFor(12_000);
    await expect(
      page.locator(".sl.sl-failed"),
      "loading screen must fail after timeout when no picture is drawn",
    ).toBeVisible();
    await expect(page.locator(".sl-oops p")).toHaveText(
      "The game didn't load.",
    );
    await expect(page.locator(".sl-oops button")).toHaveText("Try again");
    expect(await page.locator(".page-buttons button").count()).toBe(0);
  });

  test("borders stay below focused keyboard buttons and status messages on the rendered picture at 1280x720", async ({
    page,
  }) => {
    await startBackend(sampleWithPage, "loss");
    const url = await startClient(sampleWithPage, "s6-page");
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(url);
    await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
      timeout: 30_000,
    });
    await expect(page.locator(".sl")).toHaveCount(0);
    await expect(page.locator("#ds-bg")).toBeVisible();

    const countChangedPixels = async (a: Buffer, b: Buffer) => {
      const ra = await sharp(a).ensureAlpha().raw().toBuffer();
      const rb = await sharp(b).ensureAlpha().raw().toBuffer();
      let diff = 0;
      for (let i = 0; i < ra.length; i += 4) {
        if (
          Math.abs(ra[i]! - rb[i]!) > 24 ||
          Math.abs(ra[i + 1]! - rb[i + 1]!) > 24 ||
          Math.abs(ra[i + 2]! - rb[i + 2]!) > 24
        ) {
          diff += 1;
        }
      }
      return diff;
    };

    // 1. Focused Spin button must visibly appear above canvas and borders.
    const spinBtn = page.getByRole("button", { name: "Spin" });
    await spinBtn.focus();
    await expect(spinBtn).toBeFocused();
    const btnBox = await spinBtn.boundingBox();
    expect(btnBox).not.toBeNull();
    const clipBtn = {
      x: Math.max(0, Math.floor(btnBox!.x) - 4),
      y: Math.max(0, Math.floor(btnBox!.y) - 4),
      width: Math.ceil(btnBox!.width) + 8,
      height: Math.ceil(btnBox!.height) + 8,
    };
    const focusedShot = await page.screenshot({ clip: clipBtn });
    await spinBtn.evaluate((el) => el.blur());
    const unfocusedShot = await page.screenshot({ clip: clipBtn });
    expect(
      await countChangedPixels(focusedShot, unfocusedShot),
      "focused Spin button must be visibly painted over canvas and borders",
    ).toBeGreaterThan(200);

    // 2. Status message ("Not enough balance") must visibly appear above canvas and borders.
    await page.route("**/api/spin", async (route) => {
      const body = route.request().postDataJSON() as {
        requestId: string;
        bet: string;
      };
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          outcome: "refused",
          requestId: body.requestId,
          bet: body.bet,
          balance: "0",
        }),
      });
    });
    const statusClip = { x: 420, y: 0, width: 440, height: 70 };
    const beforeStatus = await page.screenshot({ clip: statusClip });
    await page.keyboard.press("Space");
    const statusLine = page.locator('body.game > [role="status"]');
    await expect(statusLine).not.toBeEmpty();
    const afterStatus = await page.screenshot({ clip: statusClip });
    expect(
      await countChangedPixels(beforeStatus, afterStatus),
      "status line message must be visibly painted over canvas and borders",
    ).toBeGreaterThan(200);
  });

  test("borders blur and darken without ctx.filter, keep last size on fast turn-back, never bake during rounds, and ignore address-bar jitter", async ({
    page,
  }) => {
    await startBackend(sampleWithPage, "loss,loss,loss");
    const url = await startClient(sampleWithPage, "s6-page");
    await page.setViewportSize({ width: 390, height: 844 });

    // Disable CanvasRenderingContext2D.filter (as in Safari) and count toBlob bakes.
    await page.addInitScript(() => {
      Object.defineProperty(CanvasRenderingContext2D.prototype, "filter", {
        configurable: true,
        get: () => "none",
        set: () => {},
      });
      let count = 0;
      let inFlight = 0;
      const toBlobDesc = Object.getOwnPropertyDescriptor(
        HTMLCanvasElement.prototype,
        "toBlob",
      );
      const origToBlob =
        typeof toBlobDesc?.value === "function"
          ? (toBlobDesc.value as (
              this: HTMLCanvasElement,
              cb: BlobCallback,
              type?: string,
              quality?: number,
            ) => void)
          : undefined;
      HTMLCanvasElement.prototype.toBlob = function (
        this: HTMLCanvasElement,
        cb: BlobCallback,
        type?: string,
        quality?: number,
      ) {
        count += 1;
        inFlight += 1;
        const finish = (blob: Blob | null) => {
          cb(blob);
          setTimeout(() => {
            inFlight -= 1;
          }, 0);
        };
        const delay = window.__delayNextToBlobMs ?? 0;
        if (delay > 0) {
          window.__delayNextToBlobMs = 0;
          window.__delayedToBlobSettled = false;
          origToBlob?.call(
            this,
            (blob) => {
              setTimeout(() => {
                finish(blob);
                setTimeout(() => {
                  window.__delayedToBlobSettled = true;
                }, 0);
              }, delay);
            },
            type,
            quality,
          );
          return;
        }
        origToBlob?.call(this, finish, type, quality);
      };
      window.__borderToBlobCount = () => count;
      window.__resetBorderToBlobCount = () => {
        count = 0;
      };
      window.__inFlightToBlobs = () => inFlight;
    });

    await page.goto(url);
    await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
      timeout: 30_000,
    });
    await expect(page.locator(".sl")).toHaveCount(0);
    await exposeGame(page);
    await page.waitForFunction(() => (window.__inFlightToBlobs?.() ?? 0) === 0);

    // 1. Measure blur, darkness, lower bounds, and source resemblance on the baked border vs the scene's own raw background.
    const rawBgBytes = await readFile(
      join(sampleWithPage, "assets/images/pictures/portrait-background.png"),
    );
    const borderDataUrl = await page.evaluate(async () => {
      const img = document.querySelector<HTMLImageElement>(
        '#ds-bg .ds-bg-layer[data-look="normal"]',
      )!;
      const res = await fetch(img.src);
      const buf = new Uint8Array(await res.arrayBuffer());
      let bin = "";
      for (const b of buf) bin += String.fromCharCode(b);
      return `data:image/png;base64,${btoa(bin)}`;
    });
    const borderBytes = Buffer.from(
      borderDataUrl.slice("data:image/png;base64,".length),
      "base64",
    );

    const measureStats = async (png: Buffer) => {
      const { data, info } = await sharp(png)
        .resize(390, 844, { fit: "cover" })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      let lumSum = 0;
      let lumSqSum = 0;
      let edgeSum = 0;
      let edgeCount = 0;
      const w = info.width;
      const h = info.height;
      const lum = (x: number, y: number) => {
        const i = (y * w + x) * 4;
        return 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
      };
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const l = lum(x, y);
          lumSum += l;
          lumSqSum += l * l;
          if (x + 1 < w && y + 1 < h) {
            edgeSum +=
              Math.abs(l - lum(x + 1, y)) + Math.abs(l - lum(x, y + 1));
            edgeCount += 1;
          }
        }
      }
      const n = w * h;
      const meanLum = lumSum / n;
      const stdevLum = Math.sqrt(Math.max(0, lumSqSum / n - meanLum * meanLum));
      const coarse = await sharp(png)
        .resize(390, 844, { fit: "cover" })
        .resize(16, 16, { fit: "fill" })
        .removeAlpha()
        .raw()
        .toBuffer();
      return {
        meanLum,
        stdevLum,
        meanEdge: edgeSum / edgeCount,
        coarseRgb: Array.from(coarse),
      };
    };
    const pearson = (a: readonly number[], b: readonly number[]) => {
      const n = Math.min(a.length, b.length);
      let ma = 0;
      let mb = 0;
      for (let i = 0; i < n; i += 1) {
        ma += a[i]!;
        mb += b[i]!;
      }
      ma /= n;
      mb /= n;
      let num = 0;
      let da = 0;
      let db = 0;
      for (let i = 0; i < n; i += 1) {
        const xa = a[i]! - ma;
        const xb = b[i]! - mb;
        num += xa * xb;
        da += xa * xa;
        db += xb * xb;
      }
      const denom = Math.sqrt(da * db);
      return denom > 0 ? num / denom : 0;
    };
    const rawStats = await measureStats(rawBgBytes);
    const borderStats = await measureStats(borderBytes);
    const resemblance = pearson(rawStats.coarseRgb, borderStats.coarseRgb);
    expect(
      borderStats.meanLum,
      `border (${borderStats.meanLum.toFixed(1)}) must not be black/too dark vs raw background (${rawStats.meanLum.toFixed(1)})`,
    ).toBeGreaterThan(rawStats.meanLum * 0.45);
    expect(
      borderStats.meanLum,
      `border (${borderStats.meanLum.toFixed(1)}) must be visibly darker than raw background (${rawStats.meanLum.toFixed(1)}) without ctx.filter`,
    ).toBeLessThan(rawStats.meanLum * 0.82);
    expect(
      borderStats.stdevLum,
      `border (${borderStats.stdevLum.toFixed(1)}) must keep visible tonal variation, not a flat fill`,
    ).toBeGreaterThan(8);
    expect(
      borderStats.meanEdge,
      `border edge energy (${borderStats.meanEdge.toFixed(3)}) must stay above a flat/black floor`,
    ).toBeGreaterThan(0.03);
    expect(
      borderStats.meanEdge,
      `border edge energy (${borderStats.meanEdge.toFixed(3)}) must be strongly blurred vs raw background (${rawStats.meanEdge.toFixed(3)}) without ctx.filter`,
    ).toBeLessThan(rawStats.meanEdge * 0.65);
    expect(
      resemblance,
      `border must resemble its raw source background (Pearson r=${resemblance.toFixed(3)})`,
    ).toBeGreaterThan(0.85);

    // 2. Fast turn to uncached size and back to cached portrait while 700x400 is in-flight:
    //    wait until ALL in-flight toBlob work settles, then verify last size (portrait) won on every layer.
    await page.evaluate(() => {
      window.__delayNextToBlobMs = 120;
      window.__delayedToBlobSettled = false;
    });
    await page.setViewportSize({ width: 700, height: 400 });
    await page.waitForFunction(
      () => window.__delayNextToBlobMs === 0,
      undefined,
      { timeout: 5_000 },
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(
      () =>
        window.__delayedToBlobSettled === true &&
        (window.__inFlightToBlobs?.() ?? 0) === 0,
      undefined,
      { timeout: 5_000 },
    );
    await page.waitForFunction(() => {
      const imgs = [
        ...document.querySelectorAll<HTMLImageElement>("#ds-bg .ds-bg-layer"),
      ];
      return (
        imgs.length >= 2 &&
        imgs.every((img) => img.complete && img.naturalWidth > 0)
      );
    });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const afterRaceLayers = await page.evaluate(() =>
      [
        ...document.querySelectorAll<HTMLImageElement>("#ds-bg .ds-bg-layer"),
      ].map((img) => ({
        look: img.dataset["look"],
        w: img.naturalWidth,
        h: img.naturalHeight,
      })),
    );
    for (const layer of afterRaceLayers) {
      expect(
        layer.h,
        `portrait border must win after turn-and-turn-back race on ${layer.look} (got ${layer.w}x${layer.h})`,
      ).toBeGreaterThan(layer.w);
    }

    // 3. Turn during a round uses pre-baked turned layout with ZERO new bakes;
    //    uncached size during a round defers baking until the round ends.
    await page.waitForFunction(() => (window.__inFlightToBlobs?.() ?? 0) === 0);
    await page.evaluate(() => window.__resetBorderToBlobCount?.());
    await page.keyboard.press("Space");
    await page.waitForFunction(
      () => window.__pageTestGame?.model.read("lifecycle") !== "idle",
    );
    // Turn to the pre-baked landscape size (844x390) mid-round -> 0 bakes!
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForFunction(() => {
      const imgs = [
        ...document.querySelectorAll<HTMLImageElement>("#ds-bg .ds-bg-layer"),
      ];
      return (
        imgs.length >= 2 &&
        imgs.every(
          (img) => img.complete && img.naturalWidth > img.naturalHeight,
        )
      );
    });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    expect(
      await page.evaluate(() => window.__borderToBlobCount?.() ?? -1),
      "turning mid-round must reuse pre-baked turned borders with 0 bakes",
    ).toBe(0);

    // Resize to a brand-new uncached size mid-round -> still 0 bakes while round runs!
    await page.setViewportSize({ width: 620, height: 380 });
    await page.waitForFunction(() => window.innerWidth === 620);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    expect(
      await page.evaluate(() => window.__borderToBlobCount?.() ?? -1),
      "uncached resize mid-round must defer baking until round finishes",
    ).toBe(0);

    // Skip/finish round -> deferred bake runs once idle and finishes ALL layers before resetting counter!
    await page.keyboard.press("Space");
    await page.waitForFunction(
      () => window.__pageTestGame?.model.read("lifecycle") === "idle",
    );
    await page.waitForFunction(
      () => {
        const imgs = [
          ...document.querySelectorAll<HTMLImageElement>("#ds-bg .ds-bg-layer"),
        ];
        return (
          imgs.length >= 2 &&
          imgs.every(
            (img) =>
              img.complete &&
              img.naturalWidth === 620 &&
              img.naturalHeight === 380,
          ) &&
          (window.__inFlightToBlobs?.() ?? 0) === 0
        );
      },
      undefined,
      { timeout: 10_000 },
    );
    expect(
      await page.evaluate(() => window.__borderToBlobCount?.() ?? 0),
      "deferred resize after round must bake all border layers",
    ).toBeGreaterThanOrEqual(2);

    // 4. Phone address-bar height change (same width, <= 120px height delta) starts 0 bakes.
    await page.evaluate(() => window.__resetBorderToBlobCount?.());
    await page.setViewportSize({ width: 620, height: 320 });
    await page.waitForFunction(() => window.innerHeight === 320);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await page.waitForFunction(() => (window.__inFlightToBlobs?.() ?? 0) === 0);
    expect(
      await page.evaluate(() => window.__borderToBlobCount?.() ?? -1),
      "phone address-bar height change must not rebake borders",
    ).toBe(0);
  });

  test("borders handle a turn during loading and stop a mid-batch resize when a round begins", async ({
    page,
  }) => {
    await startBackend(sampleWithPage, "loss,loss");
    const url = await startClient(sampleWithPage, "s6-page");
    await page.setViewportSize({ width: 390, height: 844 });

    await page.addInitScript(() => {
      let count = 0;
      let inFlight = 0;
      let heldRelease: (() => void) | undefined;
      window.__holdNextToBlob = true;
      const toBlobDesc = Object.getOwnPropertyDescriptor(
        HTMLCanvasElement.prototype,
        "toBlob",
      );
      const origToBlob =
        typeof toBlobDesc?.value === "function"
          ? (toBlobDesc.value as (
              this: HTMLCanvasElement,
              cb: BlobCallback,
              type?: string,
              quality?: number,
            ) => void)
          : undefined;
      HTMLCanvasElement.prototype.toBlob = function (
        this: HTMLCanvasElement,
        cb: BlobCallback,
        type?: string,
        quality?: number,
      ) {
        count += 1;
        inFlight += 1;
        const finish = (blob: Blob | null) => {
          cb(blob);
          setTimeout(() => {
            inFlight -= 1;
          }, 0);
        };
        if (window.__holdNextToBlob) {
          window.__holdNextToBlob = false;
          origToBlob?.call(
            this,
            (blob) => {
              heldRelease = () => {
                heldRelease = undefined;
                finish(blob);
              };
            },
            type,
            quality,
          );
          return;
        }
        origToBlob?.call(this, finish, type, quality);
      };
      window.__borderToBlobCount = () => count;
      window.__resetBorderToBlobCount = () => {
        count = 0;
      };
      window.__isToBlobHeld = () => heldRelease !== undefined;
      window.__releaseHeldToBlob = () => heldRelease?.();
      window.__inFlightToBlobs = () => inFlight;
    });

    // Point 3: hold the first border bake while loading at 390x844, turn to 844x390, then release.
    await page.goto(url);
    await page.waitForFunction(() => window.__isToBlobHeld?.() === true, {
      timeout: 10_000,
    });
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForFunction(
      () => window.innerWidth === 844 && window.innerHeight === 390,
    );
    await page.evaluate(() => window.__releaseHeldToBlob?.());

    await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
      timeout: 30_000,
    });
    await expect(page.locator(".sl")).toHaveCount(0);
    await exposeGame(page);
    await page.waitForFunction(() => (window.__inFlightToBlobs?.() ?? 0) === 0);

    const afterLoadLayers = await page.evaluate(() =>
      [
        ...document.querySelectorAll<HTMLImageElement>("#ds-bg .ds-bg-layer"),
      ].map((img) => ({
        look: img.dataset["look"],
        w: img.naturalWidth,
        h: img.naturalHeight,
      })),
    );
    expect(afterLoadLayers.length).toBeGreaterThanOrEqual(2);
    for (const layer of afterLoadLayers) {
      expect(
        layer.w,
        `layer ${layer.look} must open at turned landscape width 844 (got ${layer.w}x${layer.h})`,
      ).toBe(844);
      expect(
        layer.h,
        `layer ${layer.look} must open at turned landscape height 390 (got ${layer.w}x${layer.h})`,
      ).toBe(390);
    }

    // Point 2: start an uncached resize (700x400), hold its first toBlob, start a spin,
    // then release -> the second look must NOT bake during the round and no half-made set shows.
    await page.evaluate(() => {
      window.__resetBorderToBlobCount?.();
      window.__holdNextToBlob = true;
    });
    await page.setViewportSize({ width: 700, height: 400 });
    await page.waitForFunction(() => window.__isToBlobHeld?.() === true, {
      timeout: 5_000,
    });
    expect(await page.evaluate(() => window.__borderToBlobCount?.())).toBe(1);

    await page.keyboard.press("Space");
    await page.waitForFunction(
      () => window.__pageTestGame?.model.read("lifecycle") !== "idle",
    );
    await page.evaluate(() => window.__releaseHeldToBlob?.());
    await page.waitForFunction(() => (window.__inFlightToBlobs?.() ?? 0) === 0);
    // Let microtasks/frames after the held toBlob resolve so a buggy second bake would trigger.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );

    expect(
      await page.evaluate(() => window.__borderToBlobCount?.()),
      "second look of an interrupted resize must not bake during a running round",
    ).toBe(1);
    const midRoundLayers = await page.evaluate(() =>
      [
        ...document.querySelectorAll<HTMLImageElement>("#ds-bg .ds-bg-layer"),
      ].map((img) => ({
        look: img.dataset["look"],
        w: img.naturalWidth,
        h: img.naturalHeight,
      })),
    );
    for (const layer of midRoundLayers) {
      expect(
        layer.w,
        `layer ${layer.look} must keep previous complete 844x390 border during round`,
      ).toBe(844);
    }

    // Once the round finishes, the deferred 700x400 batch completes for BOTH layers.
    await page.keyboard.press("Space");
    await page.waitForFunction(
      () => window.__pageTestGame?.model.read("lifecycle") === "idle",
    );
    await expect
      .poll(() =>
        page.evaluate(() =>
          [
            ...document.querySelectorAll<HTMLImageElement>(
              "#ds-bg .ds-bg-layer",
            ),
          ].map((img) => `${img.naturalWidth}x${img.naturalHeight}`),
        ),
      )
      .toEqual(["700x400", "700x400"]);
  });

  test("borders finish loading when viewport height shrinks within address-bar tolerance while turned borders bake", async ({
    page,
  }) => {
    await startBackend(sampleWithPage, "loss");
    const url = await startClient(sampleWithPage, "s6-page");
    await page.setViewportSize({ width: 390, height: 844 });

    // Hold the 3rd toBlob (first turned-layout border after the 2 portrait looks finish).
    await page.addInitScript(() => {
      let count = 0;
      let heldRelease: (() => void) | undefined;
      const toBlobDesc = Object.getOwnPropertyDescriptor(
        HTMLCanvasElement.prototype,
        "toBlob",
      );
      const origToBlob =
        typeof toBlobDesc?.value === "function"
          ? (toBlobDesc.value as (
              this: HTMLCanvasElement,
              cb: BlobCallback,
              type?: string,
              quality?: number,
            ) => void)
          : undefined;
      HTMLCanvasElement.prototype.toBlob = function (
        this: HTMLCanvasElement,
        cb: BlobCallback,
        type?: string,
        quality?: number,
      ) {
        count += 1;
        if (count === 3) {
          origToBlob?.call(
            this,
            (blob) => {
              heldRelease = () => {
                heldRelease = undefined;
                cb(blob);
              };
            },
            type,
            quality,
          );
          return;
        }
        origToBlob?.call(this, cb, type, quality);
      };
      window.__isToBlobHeld = () => heldRelease !== undefined;
      window.__releaseHeldToBlob = () => heldRelease?.();
    });

    await page.goto(url);
    await page.waitForFunction(() => window.__isToBlobHeld?.() === true, {
      timeout: 10_000,
    });
    // Shrink viewport height by 44 px (within 120 px address-bar tolerance) while turned borders bake.
    await page.setViewportSize({ width: 390, height: 800 });
    await page.waitForFunction(() => window.innerHeight === 800);
    await page.evaluate(() => window.__releaseHeldToBlob?.());

    await expect(
      page.locator(".sl"),
      "loading must not hang when height shrinks within address-bar tolerance while turned borders bake",
    ).toHaveCount(0, { timeout: 6_000 });
    await expect(
      page.getByRole("button", { name: "Spin", exact: true }),
    ).toBeEnabled({ timeout: 5_000 });
    const layers = await page.evaluate(() =>
      [
        ...document.querySelectorAll<HTMLImageElement>("#ds-bg .ds-bg-layer"),
      ].map((img) => ({ w: img.naturalWidth, h: img.naturalHeight })),
    );
    expect(layers.length).toBeGreaterThanOrEqual(2);
    for (const layer of layers) {
      expect(layer.w).toBe(390);
      expect(layer.h).toBe(844);
    }
  });

  test("loading stays up and blocks spins if WebGL is lost while borders bake until a restored picture draws", async ({
    page,
  }) => {
    await startBackend(sampleWithPage, "loss");
    const url = await startClient(sampleWithPage, "s6-page");
    await page.setViewportSize({ width: 480, height: 270 });

    // Point 4: lose WebGL during the first border toBlob (AFTER stage's first draw!).
    await page.addInitScript(() => {
      let loseExt: WEBGL_lose_context | null = null;
      let lostDuringBorder = false;
      const getContextDesc = Object.getOwnPropertyDescriptor(
        HTMLCanvasElement.prototype,
        "getContext",
      );
      const origGetContext =
        typeof getContextDesc?.value === "function"
          ? (getContextDesc.value as (
              this: HTMLCanvasElement,
              ...args: unknown[]
            ) => RenderingContext | null)
          : undefined;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        contextId: string,
        ...args: unknown[]
      ) {
        const ctx = origGetContext
          ? origGetContext.apply(this, [contextId, ...args])
          : null;
        if (
          this.isConnected &&
          !loseExt &&
          (ctx instanceof WebGL2RenderingContext ||
            ctx instanceof WebGLRenderingContext)
        ) {
          loseExt = ctx.getExtension("WEBGL_lose_context");
          if (loseExt) {
            const ext = loseExt;
            window.__restoreStartupContext = () => ext.restoreContext();
          }
        }
        return ctx;
      } as typeof HTMLCanvasElement.prototype.getContext;

      const toBlobDesc = Object.getOwnPropertyDescriptor(
        HTMLCanvasElement.prototype,
        "toBlob",
      );
      const origToBlob =
        typeof toBlobDesc?.value === "function"
          ? (toBlobDesc.value as (
              this: HTMLCanvasElement,
              cb: BlobCallback,
              type?: string,
              quality?: number,
            ) => void)
          : undefined;
      HTMLCanvasElement.prototype.toBlob = function (
        this: HTMLCanvasElement,
        cb: BlobCallback,
        type?: string,
        quality?: number,
      ) {
        if (!lostDuringBorder && loseExt) {
          lostDuringBorder = true;
          loseExt.loseContext();
        }
        origToBlob?.call(this, cb, type, quality);
      };
    });

    let spinRequests = 0;
    page.on("request", (req) => {
      if (new URL(req.url()).pathname === "/api/spin") spinRequests += 1;
    });

    await page.clock.install();
    await page.goto(url);
    await expect(page.locator(".sl")).toBeVisible();
    await expect(page.getByRole("button", { name: "Spin" })).toBeAttached();
    await page.clock.runFor(4000);
    await expect(
      page.locator(".sl"),
      "loading screen must stay up when WebGL is lost during border baking",
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Spin" })).toBeDisabled();
    await page.keyboard.press("Space");
    await page.clock.runFor(500);
    expect(
      spinRequests,
      "Space must not send a paid spin while graphics are lost during loading",
    ).toBe(0);

    // Restoring graphics draws a fresh picture, ends loading, and enables Spin.
    await page.evaluate(() => window.__restoreStartupContext?.());
    await page.clock.runFor(4000);
    await expect(page.locator(".sl")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
    await page.keyboard.press("Space");
    await expect.poll(() => spinRequests).toBe(1);
  });

  test("losing WebGL halfway through loading fade shows retry prompt if left lost and opens when restored after two seconds", async ({
    browser,
  }) => {
    await startBackend(sampleWithPage, "loss");
    const url = await startClient(sampleWithPage, "s6-page");

    const hookLoseContext = () => {
      let loseExt: WEBGL_lose_context | null = null;
      const getContextDesc = Object.getOwnPropertyDescriptor(
        HTMLCanvasElement.prototype,
        "getContext",
      );
      const origGetContext =
        typeof getContextDesc?.value === "function"
          ? (getContextDesc.value as (
              this: HTMLCanvasElement,
              ...args: unknown[]
            ) => RenderingContext | null)
          : undefined;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        contextId: string,
        ...args: unknown[]
      ) {
        const ctx = origGetContext
          ? origGetContext.apply(this, [contextId, ...args])
          : null;
        if (
          this.isConnected &&
          !loseExt &&
          (ctx instanceof WebGL2RenderingContext ||
            ctx instanceof WebGLRenderingContext)
        ) {
          loseExt = ctx.getExtension("WEBGL_lose_context");
          if (loseExt) {
            const ext = loseExt;
            window.__loseStartupContext = () => ext.loseContext();
            window.__restoreStartupContext = () => ext.restoreContext();
          }
        }
        return ctx;
      } as typeof HTMLCanvasElement.prototype.getContext;
    };

    const advanceIntoMidFade = async (page: Page) => {
      await expect(page.locator(".sl")).toBeVisible();
      await expect(page.getByRole("button", { name: "Spin" })).toBeAttached();
      let sawMidFade = false;
      for (let i = 0; i < 80; i += 1) {
        const op = await page.evaluate(() => {
          const el = document.querySelector<HTMLElement>(".sl");
          return el ? Number.parseFloat(getComputedStyle(el).opacity) : -1;
        });
        if (op > 0.05 && op < 0.92) {
          sawMidFade = true;
          break;
        }
        if (op < 0) break;
        await page.clock.runFor(60);
      }
      expect(sawMidFade, "must catch loading screen halfway through fade").toBe(
        true,
      );
    };

    // Case 1: lose WebGL halfway through the fade and leave it lost -> failure text + Try again.
    const ctx1 = await browser.newContext({
      viewport: { width: 480, height: 270 },
    });
    const page1 = await ctx1.newPage();
    try {
      await page1.addInitScript(hookLoseContext);
      await page1.clock.install();
      await page1.goto(url);
      await advanceIntoMidFade(page1);
      await page1.evaluate(() => window.__loseStartupContext?.());
      for (let i = 0; i < 24; i += 1) {
        await page1.clock.runFor(500);
      }
      await expect(
        page1.getByRole("alert"),
        "leaving WebGL lost after mid-fade loss must show visible failure text",
      ).toBeVisible();
      await expect(page1.getByRole("alert")).toContainText(
        "The game didn't load.",
      );
      await expect(
        page1.getByRole("button", { name: "Try again" }),
        "must show Try again button when graphics stay lost",
      ).toBeVisible();
    } finally {
      await ctx1.close();
    }

    // Case 2: lose WebGL halfway through the fade and restore after 2 s -> game opens cleanly.
    const ctx2 = await browser.newContext({
      viewport: { width: 480, height: 270 },
    });
    const page2 = await ctx2.newPage();
    try {
      await page2.addInitScript(hookLoseContext);
      await page2.clock.install();
      await page2.goto(url);
      await advanceIntoMidFade(page2);
      await page2.evaluate(() => window.__loseStartupContext?.());
      for (let i = 0; i < 4; i += 1) {
        await page2.clock.runFor(500);
      }
      await expect(
        page2.getByRole("button", { name: "Spin", exact: true }),
      ).toBeDisabled();
      await page2.evaluate(() => window.__restoreStartupContext?.());
      for (let i = 0; i < 10; i += 1) {
        await page2.clock.runFor(400);
      }
      await expect(
        page2.locator(".sl"),
        "loading screen must clear once WebGL restores after mid-fade loss",
      ).toHaveCount(0);
      await expect(
        page2.getByRole("button", { name: "Spin", exact: true }),
      ).toBeEnabled();
    } finally {
      await ctx2.close();
    }
  });

  test("empty page.json, loading alone, and borders alone add only their own part", async ({
    page,
  }) => {
    await startBackend(sampleWithPage, "loss");
    const url = await startClient(sampleWithPage, "s6-page");
    await page.setViewportSize({ width: 760, height: 360 });

    let currentPageJson: Record<string, unknown> = { schemaVersion: 1 };
    let stripBoot = true;
    await page.route("**/game/page.json", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(currentPageJson),
      });
    });
    await page.route(
      (u) => u.pathname === "/" || u.pathname === "/index.html",
      async (route) => {
        const res = await route.fetch();
        let html = await res.text();
        if (stripBoot) {
          html = html.replace(
            /<style id="mechanaria-page-boot"[^>]*>[\s\S]*?<\/style>/,
            "",
          );
        }
        await route.fulfill({ response: res, body: html });
      },
    );

    const openWith = async (config: Record<string, unknown>) => {
      currentPageJson = config;
      stripBoot = !config["loading"];
      await page.goto(url);
      await expect(
        page.getByRole("button", { name: "Spin", exact: true }),
      ).toBeEnabled({ timeout: 10_000 });
      await expect(page.locator(".sl")).toHaveCount(0);
    };

    const countOf = (selector: string) => page.locator(selector).count();

    // 1. None ({ schemaVersion: 1 }): adds nothing at all.
    await openWith({ schemaVersion: 1 });
    expect(await countOf("#ds-bg")).toBe(0);
    expect(await countOf("#ds-fs")).toBe(0);
    expect(await countOf("#ds-info-btn")).toBe(0);
    expect(await countOf("#ds-info-pop")).toBe(0);
    expect(await countOf(".sb-credit")).toBe(0);
    expect(await countOf("#ds-rounds")).toBe(0);

    // 2. loading alone.
    await openWith({ schemaVersion: 1, loading: true });
    expect(await countOf("#ds-bg")).toBe(0);
    expect(await countOf("#ds-fs")).toBe(0);
    expect(await countOf("#ds-info-btn")).toBe(0);
    expect(await countOf("#ds-info-pop")).toBe(0);
    expect(await countOf(".sb-credit")).toBe(0);
    expect(await countOf("#ds-rounds")).toBe(0);

    // 3. borders alone.
    await openWith({ schemaVersion: 1, borders: true });
    await expect(page.locator("#ds-bg")).toBeVisible();
    expect(await countOf("#ds-fs")).toBe(0);
    expect(await countOf("#ds-info-btn")).toBe(0);
    expect(await countOf("#ds-info-pop")).toBe(0);
    expect(await countOf(".sb-credit")).toBe(0);
    expect(await countOf("#ds-rounds")).toBe(0);
  });

  test("fullscreen, credit, info, and recordedRounds each work alone without an unasked info button or window", async ({
    page,
  }) => {
    await startBackend(sampleWithPage, "loss");
    const url = await startClient(sampleWithPage, "s6-page");
    await page.setViewportSize({ width: 760, height: 360 });

    let currentPageJson: Record<string, unknown> = { schemaVersion: 1 };
    await page.route("**/game/page.json", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(currentPageJson),
      });
    });
    await page.route(
      (u) => u.pathname === "/" || u.pathname === "/index.html",
      async (route) => {
        const res = await route.fetch();
        const html = (await res.text()).replace(
          /<style id="mechanaria-page-boot"[^>]*>[\s\S]*?<\/style>/,
          "",
        );
        await route.fulfill({ response: res, body: html });
      },
    );

    const openWith = async (config: Record<string, unknown>, query = "") => {
      currentPageJson = config;
      await page.goto(`${url}${query}`);
      await expect(
        page.getByRole("button", { name: "Spin", exact: true }),
      ).toBeEnabled({ timeout: 10_000 });
      await expect(page.locator(".sl")).toHaveCount(0);
    };

    const countOf = (selector: string) => page.locator(selector).count();

    // 4. fullscreen alone: no unasked info button or window.
    await openWith({ schemaVersion: 1, fullscreen: true });
    await expect(page.locator("#ds-fs")).toBeVisible();
    expect(await countOf("#ds-bg")).toBe(0);
    expect(await countOf("#ds-info-btn")).toBe(0);
    expect(await countOf("#ds-info-pop")).toBe(0);
    expect(await countOf(".sb-credit")).toBe(0);
    expect(await countOf("#ds-rounds")).toBe(0);

    // 5. credit alone: no unasked info button or window when credit fits in its corner.
    await openWith({ schemaVersion: 1, credit: true });
    await expect(page.locator(".sb-credit")).toBeVisible();
    expect(await countOf("#ds-bg")).toBe(0);
    expect(await countOf("#ds-fs")).toBe(0);
    expect(
      await countOf("#ds-info-btn"),
      "credit alone must not create an unasked info button",
    ).toBe(0);
    expect(
      await countOf("#ds-info-pop"),
      "credit alone must not create an empty info window",
    ).toBe(0);
    expect(await countOf("#ds-rounds")).toBe(0);

    // When credit has no free corner (huge safe insets), info window appears to hold it,
    // and disappears again when space returns.
    await page.evaluate(() => {
      const root = document.documentElement.style;
      root.setProperty("--ds-safe-left", "360px");
      root.setProperty("--ds-safe-right", "360px");
    });
    await expect(page.locator("#ds-info-btn")).toBeVisible();
    await expect(page.locator("#ds-info-pop .sb-credit")).toHaveCount(1);
    await page.evaluate(() => {
      const root = document.documentElement.style;
      root.removeProperty("--ds-safe-left");
      root.removeProperty("--ds-safe-right");
    });
    await expect(page.locator("#ds-info-btn")).toHaveCount(0);
    await expect(page.locator("#ds-info-pop")).toHaveCount(0);

    // 6. info alone.
    await openWith({
      schemaVersion: 1,
      info: { title: "Only info", summary: "Just words." },
    });
    await expect(page.locator("#ds-info-btn")).toBeVisible();
    await page.locator("#ds-info-btn").click();
    await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
    await expect(page.locator("#ds-info-pop")).toContainText("Only info");
    await expect(page.locator("#ds-info-pop")).toContainText("Just words.");
    expect(await countOf("#ds-bg")).toBe(0);
    expect(await countOf("#ds-fs")).toBe(0);
    expect(await countOf(".sb-credit")).toBe(0);
    expect(await countOf("#ds-rounds")).toBe(0);

    // 7. recordedRounds alone (?speed-probe): info window exists for chosen-round note; no borders/fs/credit.
    await openWith(
      {
        schemaVersion: 1,
        recordedRounds: [{ round: "big-win", label: "Big win" }],
      },
      "?speed-probe",
    );
    expect(await countOf("#ds-rounds")).toBe(1);
    await expect(page.locator("#ds-info-btn")).toBeVisible();
    expect(await countOf("#ds-info-pop")).toBe(1);
    expect(await countOf("#ds-bg")).toBe(0);
    expect(await countOf("#ds-fs")).toBe(0);
    expect(await countOf(".sb-credit")).toBe(0);

    // 8. Any page element with the hidden attribute must compute display: none (never overridden by display: flex).
    const hiddenDisplays = await page.evaluate(() => {
      const results: Record<string, string> = {};
      for (const sel of ["#ds-info-btn", "#ds-info-pop", "#ds-rounds"]) {
        const el = document.querySelector<HTMLElement>(sel);
        if (!el) continue;
        el.hidden = true;
        results[sel] = getComputedStyle(el).display;
      }
      return results;
    });
    expect(hiddenDisplays).toEqual({
      "#ds-info-btn": "none",
      "#ds-info-pop": "none",
      "#ds-rounds": "none",
    });
  });

  test("if border toBlob throws during startup, resize listener and borders clean up behind the failure screen", async ({
    page,
  }) => {
    await startBackend(sampleWithPage, "loss");
    const url = await startClient(sampleWithPage, "s6-page");
    await page.setViewportSize({ width: 480, height: 270 });

    await page.addInitScript(() => {
      let count = 0;
      let threwOnce = false;
      const toBlobDesc = Object.getOwnPropertyDescriptor(
        HTMLCanvasElement.prototype,
        "toBlob",
      );
      const origToBlob =
        typeof toBlobDesc?.value === "function"
          ? (toBlobDesc.value as (
              this: HTMLCanvasElement,
              cb: BlobCallback,
              type?: string,
              quality?: number,
            ) => void)
          : undefined;
      HTMLCanvasElement.prototype.toBlob = function (
        this: HTMLCanvasElement,
        cb: BlobCallback,
        type?: string,
        quality?: number,
      ) {
        count += 1;
        if (!threwOnce) {
          threwOnce = true;
          throw new Error("simulated toBlob failure");
        }
        origToBlob?.call(this, cb, type, quality);
      };
      window.__borderToBlobCount = () => count;
      window.__resetBorderToBlobCount = () => {
        count = 0;
      };
    });

    await page.goto(url);
    await expect(
      page.locator(".sl.sl-failed"),
      "toBlob throw during border startup must show loading failure prompt",
    ).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(".sl-oops button")).toHaveText("Try again");
    expect(
      await page.locator("#ds-bg").count(),
      "#ds-bg must be removed when border startup fails",
    ).toBe(0);
    expect(
      await page.evaluate(() =>
        document.body.classList.contains("ds-has-borders"),
      ),
      "ds-has-borders class must be removed when border startup fails",
    ).toBe(false);

    // Resize behind the failure screen must NOT trigger any more border bakes.
    await page.evaluate(() => window.__resetBorderToBlobCount?.());
    await page.setViewportSize({ width: 640, height: 360 });
    await page.waitForFunction(() => window.innerWidth === 640);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    expect(
      await page.evaluate(() => window.__borderToBlobCount?.() ?? -1),
      "resize listener must not survive a border startup failure",
    ).toBe(0);
  });

  test("wrong server fingerprint during start tears down borders and controls and shows retry prompt", async ({
    page,
  }) => {
    await startBackend(sampleWithPage, "loss");
    const url = await startClient(sampleWithPage, "s6-page");
    await page.setViewportSize({ width: 480, height: 270 });
    await page.route("**/api/game", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ fingerprint: "0".repeat(64) }),
      });
    });
    await page.goto(url);
    await expect(
      page.locator(".sl.sl-failed"),
      "wrong fingerprint during start must fail into loading retry prompt",
    ).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(".sl-oops button")).toHaveText("Try again");
    expect(
      await page
        .locator("#ds-bg, #ds-fs, #ds-info-btn, .sb-credit, #ds-rounds")
        .count(),
      "wrong fingerprint must tear down borders and corner controls",
    ).toBe(0);
    expect(
      await page.locator(".page-buttons button").count(),
      "wrong fingerprint must stop game input buttons",
    ).toBe(0);
  });

  test("stop() right after resize never re-attaches page chrome or recorded-round buttons", async ({
    page,
  }) => {
    await startBackend(sampleWithPage, "loss");
    const url = await startClient(sampleWithPage, "s6-page");
    await page.setViewportSize({ width: 640, height: 360 });
    await page.goto(`${url}?speed-probe`);
    await expect(page.locator("#ds-rounds")).toHaveCount(1, {
      timeout: 10_000,
    });
    await expect(page.locator("#ds-info-btn")).toBeVisible();
    await expect(page.locator(".sl")).toHaveCount(0);
    await exposeGame(page);

    // Fire resize and call stop() synchronously before the scheduled rAF fires.
    await page.evaluate(() => {
      window.dispatchEvent(new Event("resize"));
      window.__pageTestGame?.stop();
    });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
        ),
    );
    expect(
      await page.locator("#ds-rounds, #ds-rounds-safe-probe").count(),
      "#ds-rounds must stay removed after stop() right after resize",
    ).toBe(0);
    expect(
      await page
        .locator("#ds-bg, #ds-fs, #ds-info-btn, #ds-info-pop, .sb-credit")
        .count(),
      "chrome and borders must stay removed after stop() right after resize",
    ).toBe(0);
  });

  for (const look of [
    { name: "the sheet", folder: () => sampleSymbolsPage, darkens: 15 },
    // Dimming darkens the losing symbols alone, so the opening as a whole loses less.
    { name: "dimming", folder: () => sampleDimmedPage, darkens: 3 },
  ] as const) {
    for (const layout of [
      { name: "landscape", viewport: { width: 760, height: 360 } },
      { name: "portrait", viewport: { width: 390, height: 844 } },
    ] as const) {
      test(`wins.style symbols with ${look.name} keeps the page intact, dims only the reels, handles early spin, and stays clean on loss in ${layout.name}`, async ({
        page,
      }) => {
        const watcher = watchErrors(page);
        try {
          await startBackend(look.folder(), "small-win,big-win,loss");
          const url = await startClient(
            look.folder(),
            `s6-symbols-${look.name}`,
          );
          await page.setViewportSize(layout.viewport);
          await page.clock.install();
          await page.goto(url);
          await expect(page.locator(".sl")).toBeVisible();
          await page.clock.runFor(4000);
          await expect(page.locator(".sl")).toHaveCount(0);
          const raise = page.getByRole("button", {
            name: "Raise the bet",
            exact: true,
          });
          await expect(raise).toBeEnabled();
          await expect(page.locator("#ds-bg")).toBeVisible();
          await expect(page.locator("#ds-fs")).toBeVisible();
          await expect(page.locator("#ds-info-btn")).toBeVisible();
          await expect(page.locator(".sb-credit")).toBeVisible();
          await holdTime(page);
          await drawLess(page);
          await exposeGame(page);

          const meanLuma = async (png: Buffer) => {
            const { data, info } = await sharp(png)
              .ensureAlpha()
              .raw()
              .toBuffer({ resolveWithObject: true });
            let sum = 0;
            for (let i = 0; i < data.length; i += 4) {
              sum +=
                0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
            }
            return sum / (info.width * info.height);
          };
          const diffPixels = async (a: Buffer, b: Buffer) => {
            const ra = await sharp(a).ensureAlpha().raw().toBuffer();
            const rb = await sharp(b).ensureAlpha().raw().toBuffer();
            let diff = 0;
            for (let i = 0; i < Math.min(ra.length, rb.length); i += 4) {
              if (
                Math.abs(ra[i]! - rb[i]!) > 14 ||
                Math.abs(ra[i + 1]! - rb[i + 1]!) > 14 ||
                Math.abs(ra[i + 2]! - rb[i + 2]!) > 14
              ) {
                diff += 1;
              }
            }
            return diff;
          };

          const openingClip = await page.evaluate(() => {
            const c = window.__pageTestGame?.corners({
              scene: "pocket-table",
              element: "reel-cells",
            });
            if (!c) throw new Error("Missing reel-cells corners");
            const xs = c.map((p) => p.x);
            const ys = c.map((p) => p.y);
            const x = Math.max(0, Math.floor(Math.min(...xs)));
            const y = Math.max(0, Math.floor(Math.min(...ys)));
            return {
              x,
              y,
              width: Math.ceil(Math.max(...xs)) - x,
              height: Math.ceil(Math.max(...ys)) - y,
            };
          });
          // Sample the page border + corner chrome region strictly outside the game canvas.
          const canvasBox = await page.locator("canvas").boundingBox();
          expect(
            canvasBox,
            `${layout.name} canvas must have bounds`,
          ).not.toBeNull();
          const pageRegionClip =
            layout.name === "landscape"
              ? {
                  x: 0,
                  y: 0,
                  width: Math.max(10, Math.floor(canvasBox!.x)),
                  height: layout.viewport.height,
                }
              : {
                  x: 0,
                  y: 0,
                  width: layout.viewport.width,
                  height: Math.max(10, Math.floor(canvasBox!.y)),
                };
          const restPageRegion = await page.screenshot({
            clip: pageRegionClip,
          });
          expect(
            await meanLuma(restPageRegion),
            `${layout.name} border/chrome region must be visible (not black)`,
          ).toBeGreaterThan(10);

          // 1. Win round: dark sheet dims the reel opening while keeping the page around it untouched.
          await startRound(page);
          await page.clock.runFor(1500);
          const duringWinPage = await page.screenshot({ clip: pageRegionClip });
          expect(
            await diffPixels(restPageRegion, duringWinPage),
            `${layout.name} dark sheet must not cover borders or chrome outside reels`,
          ).toBe(0);
          const duringWinOpenLuma = await meanLuma(
            await page.screenshot({ clip: openingClip }),
          );
          for (let i = 0; i < 40; i += 1) {
            if (await raise.isEnabled()) break;
            await page.clock.runFor(150);
          }
          await expect(raise).toBeEnabled();
          await page.clock.runFor(800);
          const calmAfterWinOpening = await page.screenshot({
            clip: openingClip,
          });
          const calmAfterWinOpenLuma = await meanLuma(calmAfterWinOpening);
          expect(
            calmAfterWinOpenLuma - duringWinOpenLuma,
            `${layout.name} symbols-style win must dim the reel opening noticeably`,
          ).toBeGreaterThan(look.darkens);

          // 2. Big win interrupted by early spin -> starts the following loss cleanly.
          await startRound(page);
          await page.clock.runFor(1500);
          const duringBigWinOpening = await page.screenshot({
            clip: openingClip,
          });
          // The big win's grid is lighter than the small win's, so only the same symbols can be
          // compared: both grids have the same first reel, and its top and bottom symbol lose here.
          const losersLuma = async (opening: Buffer) => {
            const { width = 0, height = 0 } = await sharp(opening).metadata();
            const cells = await Promise.all(
              [0, 2].map(async (row) =>
                meanLuma(
                  await sharp(opening)
                    .extract({
                      left: 0,
                      top: Math.floor((row * height) / 3),
                      width: Math.floor(width / 5),
                      height: Math.floor(height / 3),
                    })
                    .png()
                    .toBuffer(),
                ),
              ),
            );
            return (cells[0]! + cells[1]!) / 2;
          };
          expect(
            (await losersLuma(calmAfterWinOpening)) -
              (await losersLuma(duringBigWinOpening)),
            `${layout.name} big-win must dim the reel opening before early spin`,
          ).toBeGreaterThan(look.darkens);
          // Skip count-up, then start early spin (loss) while the win is still leaving.
          await page.keyboard.press("Space");
          await page.clock.runFor(50);
          await expect(raise).toBeEnabled();
          await startRound(page);
          await expect(raise).toBeDisabled();

          // 3. Loss round: advance past reels rest and settle -> nothing of a win shows, page intact.
          for (let i = 0; i < 30; i += 1) {
            if (await raise.isEnabled()) break;
            await page.clock.runFor(100);
          }
          await expect(raise).toBeEnabled();
          const lossSettledOpen = await page.screenshot({ clip: openingClip });
          await page.clock.runFor(500);
          const lossPostRestOpen = await page.screenshot({ clip: openingClip });
          expect(
            await diffPixels(lossSettledOpen, lossPostRestOpen),
            `${layout.name} loss reel opening must stay still with no win presentation`,
          ).toBe(0);
          expect(
            calmAfterWinOpenLuma - (await meanLuma(lossPostRestOpen)),
            `${layout.name} loss must not draw a dark sheet over the reels`,
          ).toBeLessThan(12);
          expect(
            await page.evaluate(() => ({
              celebrates:
                window.__pageTestGame?.model.read("settled.celebrates"),
              settledWin: window.__pageTestGame?.model.read("settled.win"),
              shownWin: window.__pageTestGame?.model.read("shown.win"),
            })),
          ).toEqual({ celebrates: false, settledWin: "0", shownWin: "0" });

          // Page borders and corner chrome stayed untouched through win, early spin, and loss.
          const finalPageRegion = await page.screenshot({
            clip: pageRegionClip,
          });
          expect(
            await diffPixels(restPageRegion, finalPageRegion),
            `${layout.name} borders and chrome must remain identical after win, early spin, and loss`,
          ).toBe(0);
          await expect(page.locator("#ds-bg")).toBeVisible();
          await expect(page.locator("#ds-fs")).toBeVisible();
          await expect(page.locator("#ds-info-btn")).toBeVisible();
          await expect(page.locator(".sb-credit")).toBeVisible();
          expect(watcher.problems).toEqual([]);
        } finally {
          watcher.stop();
        }
      });
    }
  }
});
