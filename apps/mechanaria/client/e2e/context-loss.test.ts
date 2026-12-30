import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyArchive } from "@emotiona/consumer";
import { expect, test, type Page } from "@playwright/test";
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
import { copyGame, session } from "./game-folder.ts";
import type {} from "./pages/stage.ts";
import { createServer, freePort } from "./server.ts";
import { listenToSpeakers, soundsInOrder } from "./speakers.ts";
import { drawLess, holdTime, startRound } from "./time.ts";
import { installWebGLMeter } from "./webgl-meter.ts";

declare global {
  interface Window {
    __ctxGame?: Awaited<ReturnType<typeof openGame>>;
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
let s6CornersFolder: string;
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

    // Second Sample Six copy configured with `corners` win boxes.
    const cornersParent = join(workerTemp, "corners-parent");
    await mkdir(cornersParent);
    s6CornersFolder = await copyGame(cornersParent, "sample-six");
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

      // Verify nothing was uploaded twice to the same restored texture id.
      const restoreSnap = await page.evaluate(() =>
        window.__mechanariaWebGLMeter!.snapshot(),
      );
      const imageUploadsByTex = new Map<number, number>();
      for (const u of restoreSnap.uploads) {
        if (u.sourceKind === "ImageBitmap") {
          imageUploadsByTex.set(
            u.texId,
            (imageUploadsByTex.get(u.texId) ?? 0) + 1,
          );
        }
      }
      for (const [texId, count] of imageUploadsByTex) {
        expect(
          count,
          `restored ImageBitmap texId=${texId} must be uploaded once, not ${count} times`,
        ).toBe(1);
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

  for (const [layout, viewport] of [
    ["landscape", compactLand],
    ["portrait", compactPort],
  ] as const) {
    test(`Sample Six ${layout}: rest, held/disabled button, spinning, first box, big-win count, and special-win sign`, async ({
      page,
    }) => {
      const watcher = watchContextLossErrors(page);
      try {
        await startGameServer(s6Folder, "r265,feature,loss");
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

        // 3. While the reels spin (bet buttons disabled during spin).
        await verifyContextLossAt(page, {
          name: `Sample Six ${layout} spinning`,
          reach: async (p) => {
            await startRound(p);
            await p.clock.runFor(400);
          },
        });

        // 4. At the first box (reels have stopped, boxes arriving).
        await verifyContextLossAt(page, {
          name: `Sample Six ${layout} first box`,
          reach: async (p) => {
            await p.clock.runFor(800);
          },
        });

        // 5. While the count of a big win rises.
        await verifyContextLossAt(page, {
          name: `Sample Six ${layout} big-win count rising`,
          reach: async (p) => {
            await p.clock.runFor(920);
          },
        });

        await finishHeldRound(page);
        expect(
          await page.evaluate(() => window.__ctxGame!.model.read("shown.win")),
        ).toBe("800");

        // 6. During a special win's sign and look transition.
        await verifyContextLossAt(page, {
          name: `Sample Six ${layout} special-win sign`,
          reach: async (p) => {
            await startRound(p);
            await p.clock.runFor(1500);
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
        await verifyContextLossAt(page, {
          name: `Pocket Lines ${layout} first box`,
          reach: async (p) => {
            await p.clock.runFor(800);
          },
        });

        // 5. While the count of the largest win rises.
        await verifyContextLossAt(page, {
          name: `Pocket Lines ${layout} largest-win count rising`,
          reach: async (p) => {
            await p.clock.runFor(900);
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
    ["gilded", () => s6Folder, "s6"],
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

        // Landscape arrival (mid-reveal ~1320 ms from spin start) and pulse (~2200 ms).
        await verifyContextLossAt(page, {
          name: `${kind} landscape arrival`,
          reach: async (p) => {
            await startRound(p);
            await p.clock.runFor(1320);
          },
        });
        await verifyContextLossAt(page, {
          name: `${kind} landscape pulse`,
          reach: async (p) => {
            await p.clock.runFor(880);
          },
        });
        await finishHeldRound(page);

        // Portrait arrival and pulse.
        await page.setViewportSize(compactPort);
        await page.clock.runFor(64);
        await verifyContextLossAt(page, {
          name: `${kind} portrait arrival`,
          reach: async (p) => {
            await startRound(p);
            await p.clock.runFor(1320);
          },
        });
        await verifyContextLossAt(page, {
          name: `${kind} portrait pulse`,
          reach: async (p) => {
            await p.clock.runFor(880);
          },
        });
        await finishHeldRound(page);
        expect(watcher.problems).toEqual([]);
      } finally {
        watcher.stop();
      }
    });
  }

  test("two consecutive losses and a turn between loss and restore keep the round and next spin intact", async ({
    page,
  }) => {
    const watcher = watchContextLossErrors(page);
    try {
      await startGameServer(s6Folder, "r265,loss");
      const url = await clientUrl(s6Folder, "s6");
      await openHeldGame(page, url, compactLand);

      // 1. Two losses one after the other mid-count.
      await verifyContextLossAt(page, {
        name: "two consecutive losses during big win",
        reach: async (p) => {
          await startRound(p);
          await p.clock.runFor(1900);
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
      await startGameServer(s6Folder, "loss,line-win,loss");
      const url = await clientUrl(s6Folder, "s6");
      await listenToSpeakers(page);
      await openHeldGame(page, url, compactLand);

      // 1. Losing round: context loss right after reels stop shows no celebration.
      await verifyContextLossAt(page, {
        name: "losing spin after reels rest",
        reach: async (p) => {
          await startRound(p);
          await p.clock.runFor(1150);
        },
      });
      await finishHeldRound(page);
      expect(
        await page.evaluate(() => ({
          celebrates: window.__ctxGame!.model.read("settled.celebrates"),
          win: window.__ctxGame!.model.read("shown.win"),
          balance: window.__ctxGame!.model.read("shown.balance"),
        })),
      ).toEqual({ celebrates: false, win: "0", balance: "99900" });

      // 2. Return equal to bet (line-win = €1.00 on €1.00 bet): plain box only, no celebration.
      await verifyContextLossAt(page, {
        name: "return equal to bet during plain box",
        reach: async (p) => {
          await startRound(p);
          await p.clock.runFor(1300);
        },
      });
      await finishHeldRound(page);
      const played = await soundsInOrder(page);
      expect(
        played.filter((s) =>
          ["line-win", "count-up-tick", "special-win"].includes(s),
        ),
        "no celebratory sound may play on a loss or <= bet return",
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
});
